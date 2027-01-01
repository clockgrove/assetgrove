import { sharePlan } from "./storage-share.ts";
import { approvalPath, verifiedIdentity, writeApproval } from "../approvals.ts";
import {
  confirmationPath,
  recordOf,
  verifiedRequest,
  writeConfirmation,
} from "../confirm/index.ts";
import type { KindRequest } from "../confirm/index.ts";
import { readPending, removePending } from "../confirm/pending.ts";
import { InputError } from "../errors.ts";
import { describeRequest, namedBatch } from "../confirm/prompt.ts";
import type { ConfirmRequest } from "../confirm/prompt.ts";
import { policyRequest, spendShown } from "../runs/execute.ts";
import type { WorkPlan } from "../runs/plan.ts";
import { rebuildBibleEditRequest } from "../bible-edit.ts";
import { rebuildSpecEditRequest } from "../spec-edit.ts";
import { pickRequest } from "./pick.ts";
import { batchEntries, pickBatchRequest } from "./pick-batch.ts";
import type { UsageInput } from "./pick.ts";
import { rebuildApproveRequest } from "./review.ts";
import {
  applySettingsChange,
  checkChange,
  notWrittenLines,
  rebuiltSettingsRequest,
} from "../settings-write.ts";
import { refusal } from "./result.ts";
import { SPEND_BATCH, batchRuns, spendBatchRequest } from "./spend-batch.ts";
import { defineCommand } from "./types.ts";
import type { RunContext } from "./types.ts";
import { pruneRequest } from "./storage.ts";
import { writeRequest } from "./write-families.ts";
import { rebuildAcceptRequest } from "../library/suggestions.ts";
import { rebuildAdoptRequest } from "../library/adopt.ts";
import type { AudioLoudness } from "../audio/profile.ts";

/**
 * A pending spend, pick or write request as a person is shown it, rebuilt from what its id hashes
 * and never from the saved summary, details or choices: a spend's from its verified body (a list
 * of runs by planning each run again from its command and arguments); a
 * pick's and a write's by making the request again from its body (the run's candidates, the
 * import and the grouping; an approve's or adopt's card) and requiring the same id. A pick that
 * replaces an asset lists its known usage again (`usage`), as the pick itself showed it. Undefined
 * when the request does not hold.
 */
async function shownRequest(
  request: ConfirmRequest,
  usage: UsageInput,
  loudness: AudioLoudness | undefined,
  ctx: RunContext,
): Promise<KindRequest | undefined> {
  if (!verifiedRequest(request)) return undefined;
  const { body } = request;
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  // The target profile a pick named or used, as its body records it.
  const profileOf = (value: unknown) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? text((value as Record<string, unknown>)["path"])
      : undefined;
  if (request.kind === "spend" && body["command"] === SPEND_BATCH) {
    // A list of runs is planned again, here and now, from each run's command and arguments.
    const runs = (Array.isArray(body["runs"]) ? body["runs"] : []).map(
      (run: Record<string, unknown>) => ({ command: run["command"], args: run["args"] }),
    );
    let why = "its runs now plan to another request";
    try {
      const rebuilt = (await spendBatchRequest(batchRuns(runs), ctx)).request;
      if (rebuilt.id === request.id) return rebuilt;
    } catch (error) {
      why = (error as Error).message;
    }
    throw new InputError(
      `the list of pending request ${request.id} cannot be confirmed as it was proposed (${why}); confirm it in the directory and environment spend batch ran in, or run spend batch again`,
    );
  }
  try {
    if (request.kind === "spend") {
      const command = text(body["command"]);
      const { jobs, forecastUsd, capUsd } = body;
      if (
        command === undefined ||
        !Array.isArray(jobs) ||
        typeof forecastUsd !== "number" ||
        typeof capUsd !== "number"
      )
        return undefined;
      const shown = spendShown(request.id, {
        command,
        jobs: jobs as WorkPlan["jobs"],
        forecastUsd,
        capUsd,
        ...(typeof body["options"] === "object" &&
          body["options"] !== null && { options: body["options"] as Record<string, unknown> }),
      });
      return { kind: "spend", id: request.id, body, ...shown };
    }
    if (request.kind === "policy") {
      const command = text(body["command"]);
      const digest = text(body["digest"]);
      const policyTextSha256 = text(body["policyTextSha256"]);
      const model = text(body["model"]);
      const probability = body["probability"];
      if (
        command === undefined ||
        digest === undefined ||
        policyTextSha256 === undefined ||
        model === undefined ||
        typeof probability !== "number"
      )
        return undefined;
      const shown = policyRequest(command, { digest, policyTextSha256 }, { model, probability });
      return shown.id === request.id ? shown : undefined;
    }
    let rebuilt: KindRequest;
    if (
      request.kind === "pick" &&
      (body["command"] === "approve" ||
        body["command"] === "library adopt" ||
        body["command"] === "card accept")
    ) {
      const again =
        body["command"] === "approve"
          ? await rebuildApproveRequest(body)
          : body["command"] === "card accept"
            ? await rebuildAcceptRequest(body)
            : await rebuildAdoptRequest(body, ctx.extensions);
      if (again === undefined) return undefined;
      rebuilt = again;
    } else if (request.kind === "pick" && body["command"] === "pick_batch") {
      // A batch is made again from each entry's run, candidate and target.
      if (!Array.isArray(body["entries"])) return undefined;
      const entries = (body["entries"] as Record<string, unknown>[]).map((entry) => {
        const run = text(entry["run"]) ?? "";
        const candidate = text(entry["candidate"]);
        const target = text(entry["target"]);
        const profile = profileOf(entry["profile"]);
        return {
          run,
          ...(candidate !== undefined && { candidate }),
          ...(target !== undefined && { target }),
          ...(profile !== undefined && { profile }),
        };
      });
      rebuilt = (
        await pickBatchRequest(
          batchEntries(entries),
          usage,
          loudness,
          Array.isArray(body["acceptFault"]) ? body["acceptFault"] : [],
        )
      ).request;
    } else if (request.kind === "pick") {
      const run = text(body["run"]);
      const target = text(body["target"]);
      const candidate = text(body["candidate"]);
      const duplicate = text(body["duplicate"]);
      if (
        duplicate !== undefined &&
        duplicate !== "existing-version" &&
        duplicate !== "keep-separate" &&
        duplicate !== "exit"
      )
        return undefined;
      const existingVersion = text(body["existingVersion"]);
      const profile = profileOf(body["profile"]);
      const labels = text((body["labels"] as { file?: unknown } | undefined)?.file);
      if (run === undefined) return undefined;
      // A turnaround pick names its bible and has no target.
      if (target === undefined && text(body["bible"]) === undefined) return undefined;
      rebuilt = await pickRequest(
        {
          run,
          ...(target !== undefined && { target }),
          ...(candidate !== undefined && { candidate }),
          ...(duplicate !== undefined && { duplicate }),
          ...(existingVersion !== undefined && { existingVersion }),
          ...(profile !== undefined && { profile }),
          ...(labels !== undefined && { labels }),
          ...(Array.isArray(body["acceptFault"]) && { acceptFault: body["acceptFault"] }),
        },
        usage,
        loudness,
      );
    } else if (request.kind === "write" && body["command"] === "storage share") {
      const asset = text(body["asset"]),
        target = text(body["target"]),
        profile = text(body["profile"]),
        until = text(body["until"]);
      if (!asset || !target || !profile || !until) return undefined;
      rebuilt = (await sharePlan({ asset, target, profile, until }, ctx)).request;
    } else if (
      request.kind === "write" &&
      (body["command"] === "storage prune" || body["command"] === "runs remove")
    ) {
      rebuilt = pruneRequest(body);
    } else if (
      request.kind === "write" &&
      (body["command"] === "bible edit" || body["command"] === "spec edit")
    ) {
      const again = await (body["command"] === "bible edit"
        ? rebuildBibleEditRequest(body)
        : rebuildSpecEditRequest(body, ctx.extensions));
      if (again === undefined) return undefined;
      rebuilt = again;
    } else {
      const importDir = text(body["import"]);
      const targetDir = text(body["target"]);
      const jitterBoundPx = body["jitterBound"];
      if (importDir === undefined || targetDir === undefined || typeof jitterBoundPx !== "number")
        return undefined;
      rebuilt = await writeRequest({
        importDir,
        grouping: request.grouping,
        targetDir,
        jitterBoundPx,
      });
    }
    return rebuilt.id === request.id ? rebuilt : undefined;
  } catch {
    return undefined;
  }
}

interface ConfirmArgs {
  id: string;
}

export const confirmCommand = defineCommand<ConfirmArgs>({
  name: "confirm",
  tool: null,
  summary:
    "confirm a pending spend, pick, write, policy, command or settings request at a terminal",
  details: `Shows the request a command saved to <stateDir>/pending/<id>.json when it exited 8
confirmation_required, and asks at the terminal. A spend, pick, write or policy request (id its digest)
writes <configDir>/confirmations/<id>.json (method terminal); a pick that names no candidate asks
which one (or none), and a batch pick asks for each entry that names none. It shows what the id hashes, rebuilt from the saved body (a spend) or by
making the pick or write request again from its run, import and grouping. A policy request is a
borderline prompt-policy answer (from the route's confirmAt up to its refuseAt): it shows the
command, the request digest, the policy text hash, the deciding model and its probability, and
only a person clears it. A spend batch shows each run's line and the total, planned again from the
saved list, and writes the batch's record; running spend batch again then writes each run's. A command a file names (kind command, id its hash) writes
<configDir>/approvals/<id>.json. A settings change (kind settings, id its digest) names each cap and
each provider's limit in words, rebuilt from the saved body, and writes all of its fields or none,
with their confirmedBy entries (method terminal), into the settings file it names. The request runs on the next try. CLI only; exits 2 without a TTY
on stdin and stderr, with no pending request of that id, or when the saved request (or its run,
import or grouping) no longer makes that id. Declining exits 8 confirmation_declined.`,
  input: {
    type: "object",
    properties: {
      id: {
        type: "string",
        description:
          "the confirmation id (a request digest or command hash) from error.confirmation.id",
        placeholder: "<hex>",
      },
    },
    required: ["id"],
    additionalProperties: false,
  },
  positionals: [{ name: "id" }],
  effect: { readOnly: false, spends: "never", writes: "settings" },
  async run(args, ctx) {
    if (!ctx.prompt) {
      return refusal(
        "invalid_input",
        "assetgrove confirm asks a person: run it at a terminal (stdin and stderr a TTY)",
        { id: args.id },
        "",
      );
    }
    const { stateDir, configDir } = ctx.settings;
    const pending = await readPending(stateDir, args.id);
    const decline = (request: ConfirmRequest, fields: Record<string, unknown>) =>
      refusal(
        "confirmation_declined",
        `confirmation ${request.id} was declined`,
        fields,
        describeRequest(request),
      );
    if (pending.kind === "settings") {
      const request = rebuiltSettingsRequest(pending);
      if (request === undefined) {
        return refusal(
          "invalid_input",
          `pending request ${args.id} does not describe the settings change its id hashes; rerun settings change to save it again`,
          { id: pending.id, kind: pending.kind },
          "",
        );
      }
      if (request.body.settings !== ctx.settings.path) {
        return refusal(
          "invalid_input",
          `pending settings change ${args.id} is for ${request.body.settings}, but the settings loaded are ${ctx.settings.path}`,
          { id: request.id, kind: request.kind },
          "",
        );
      }
      // Checked before it is shown, so a person is never asked about a change that cannot be written.
      checkChange(request.body.change, ctx.settings);
      const fields = {
        id: request.id,
        kind: request.kind,
        request: request.details,
        change: request.body.change,
      };
      if (!(await ctx.prompt.confirm(request))) return decline(request, fields);
      const result = await applySettingsChange(ctx.settings, request.body.change, {
        method: "terminal",
      });
      await removePending(stateDir, request.id);
      return {
        exitCode: 0,
        fields: { ...fields, confirmed: true, method: "terminal", ...result },
        human: [
          `confirmed ${request.id}: wrote ${result.written.join(", ") || "nothing"} to ${result.path}`,
          ...notWrittenLines(result),
        ].join("\n"),
      };
    }
    if (pending.kind !== "command") {
      const request = await shownRequest(
        pending,
        {
          ...(ctx.extensions && { registry: ctx.extensions }),
          ...(ctx.settings.audio && { audio: ctx.settings.audio }),
          ...(ctx.settings.contentCredentials && {
            contentCredentials: ctx.settings.contentCredentials,
          }),
          stateDir,
          configDir,
        },
        ctx.settings.audio?.loudness,
        ctx,
      );
      if (request === undefined) {
        return refusal(
          "invalid_input",
          `pending request ${args.id} does not describe the request its id hashes; rerun the command to save it again`,
          { id: pending.id, kind: pending.kind },
          "",
        );
      }
      const fields = { id: request.id, kind: request.kind, request: request.details };
      let choice: string | undefined;
      let choices: string[] | undefined;
      if (request.entries !== undefined && namedBatch(request) === undefined) {
        if (!ctx.prompt.chooseBatch)
          return refusal("invalid_input", "this terminal cannot choose a candidate", fields, "");
        choices = await ctx.prompt.chooseBatch(request);
        if (choices === undefined) return decline(request, fields);
      } else if (request.entries !== undefined) {
        if (!(await ctx.prompt.confirm(request))) return decline(request, fields);
      } else if (request.kind === "pick" && typeof request.body["candidate"] !== "string") {
        if (!ctx.prompt.choose)
          return refusal("invalid_input", "this terminal cannot choose a candidate", fields, "");
        choice = await ctx.prompt.choose(request);
        if (choice === undefined || choice === "none") return decline(request, fields);
      } else if (!(await ctx.prompt.confirm(request))) return decline(request, fields);
      const record = recordOf(request, "terminal", {
        ...(choice !== undefined && { choice }),
        ...(choices !== undefined && { choices }),
      });
      const path = await writeConfirmation(configDir, record);
      await removePending(stateDir, request.id);
      return {
        exitCode: 0,
        fields: {
          ...fields,
          confirmed: true,
          method: "terminal",
          record: path,
          confirmation: record,
        },
        human: `confirmed ${request.id}: wrote ${confirmationPath(configDir, request.id)}`,
      };
    }
    const request = pending;
    const fields = { id: request.id, kind: request.kind, request: request.details };
    const identity = verifiedIdentity(request.details, request.id);
    if (identity === undefined) {
      return refusal(
        "invalid_input",
        `pending request ${args.id} does not describe the command its id hashes; rerun the command to save it again`,
        { id: request.id, kind: request.kind },
        "",
      );
    }
    if (!(await ctx.prompt.confirm(request))) return decline(request, fields);
    const path = await writeApproval(configDir, identity, "terminal");
    await removePending(stateDir, request.id);
    return {
      exitCode: 0,
      fields: { ...fields, approved: true, method: "terminal", approval: path },
      human: `approved ${request.id}: wrote ${approvalPath(configDir, request.id)}`,
    };
  },
});
