/**
 * Spend, pick and write confirmation (design section 7). Sources, in order: headless settings
 * (method `headless`; a headless pick must name its candidate); the record at
 * `<configDir>/confirmations/<hex>.json` for the request's digest (a spend's, while it is unbound
 * or bound to this run and that run has not finished); a prior confirmation the
 * command names (apply's plan); the developer settings' `delegation`, within its scopes (method
 * `delegated`, src/confirm/delegation.ts; a delegated pick must name its candidate); an MCP client's form (method `elicitation`, src/confirm/mcp.ts) or
 * the inline prompt of a TTY (method `tty`); otherwise the request
 * is saved to `<stateDir>/pending/<id>.json` and, with `githubApproval` set, a person's approval on
 * GitHub answers it (method `github`, src/confirm/github.ts; a pick must name its candidate); else
 * exit 8 `confirmation_required` carries it, and
 * `assetgrove confirm <id>` completes it (method `terminal`). Every method writes the record.
 */
import { terminalCommand } from "./command.ts";
import { ConfirmationError } from "../approvals.ts";
import { InputError } from "../errors.ts";
import type { Settings } from "../settings.ts";
import type { ConfirmationMethod, ConfirmationRecord } from "../types.ts";
import { delegatedFields, delegationFor, scopeOf } from "./delegation.ts";
import type { DelegatedFields } from "./delegation.ts";
import { confirmOnGithub } from "./github.ts";
import type { GithubApprovalFields } from "./github.ts";
import { savePending } from "./pending.ts";
import { namedBatch } from "./prompt.ts";
import type { ChannelFields, ConfirmPort, ConfirmRequest } from "./prompt.ts";
import { bindingAllows, digestOf, readConfirmation, writeConfirmation } from "./records.ts";

export {
  bindConfirmation,
  bindingAllows,
  confirmationPath,
  digestOf,
  readConfirmation,
  writeConfirmation,
} from "./records.ts";
export type { ConfirmationMethod, ConfirmationRecord } from "../types.ts";

/** The kinds this module confirms. */
export type RequestKind = ConfirmationRecord["kind"];

/** A spend, pick or write request: its body hashes to its id. */
export interface KindRequest extends ConfirmRequest {
  kind: RequestKind;
  body: Record<string, unknown>;
  /** A write's grouping, whose digest its body holds, so `confirm` can check the families shown. */
  grouping?: unknown;
}

/** The `error.confirmation` of a spend, pick or write no one confirmed. */
export interface RequestConfirmation {
  kind: RequestKind;
  id: string;
  summary: string;
  confirmCommand: string;
}

/**
 * What confirming reads: the settings, a channel to ask a person when there is one, and the
 * client's name a delegated record names (an MCP client's; the CLI's when absent).
 */
export interface ConfirmGate {
  settings: Pick<
    Settings,
    "configDir" | "stateDir" | "mode" | "headless" | "delegation" | "githubApproval"
  >;
  prompt?: ConfirmPort;
  client?: string;
}

/** The gate of a command's context: its settings, its channel and its client. */
export function gateOf<S>(ctx: { settings: S; prompt?: ConfirmPort; client?: string }): {
  settings: S;
  prompt?: ConfirmPort;
  client?: string;
} {
  return {
    settings: ctx.settings,
    ...(ctx.prompt && { prompt: ctx.prompt }),
    ...(ctx.client !== undefined && { client: ctx.client }),
  };
}

/** The record of a request confirmed by `method`, with the pick's choice when it has one. */
export function recordOf(
  request: KindRequest,
  method: ConfirmationMethod,
  extra: {
    choice?: string;
    /** A batch pick's candidate of each entry, in order. */
    choices?: string[];
    operator?: string;
    channel?: ChannelFields;
    /** For method `delegated`: who delegated it, the scope and the client. */
    delegated?: DelegatedFields;
    /** A spend's run directory, which the record is bound to. */
    runDir?: string;
    /** For method `github`: the approver, their comment and its time. */
    github?: GithubApprovalFields;
  } = {},
): ConfirmationRecord {
  const { body } = request;
  const number = (value: unknown) => (typeof value === "number" ? value : 0);
  const inputs =
    typeof body["inputs"] === "object" && body["inputs"] !== null
      ? (body["inputs"] as Record<string, string>)
      : {};
  const choice =
    extra.choice ?? (typeof body["candidate"] === "string" ? body["candidate"] : undefined);
  const choices =
    extra.choices ?? (request.entries !== undefined ? namedBatch(request) : undefined);
  return {
    kind: request.kind,
    digest: request.id,
    method,
    at: new Date().toISOString(),
    forecastUsd: number(body["forecastUsd"]),
    capUsd: number(body["capUsd"]),
    inputs: { ...inputs },
    ...(choice !== undefined && { choice }),
    ...(choices !== undefined && { choices }),
    ...(extra.channel?.client !== undefined && { client: extra.channel.client }),
    ...(extra.delegated !== undefined && { client: extra.delegated.client }),
    ...(extra.channel?.approved !== undefined && { approved: extra.channel.approved }),
    ...(extra.channel?.protocolVersion !== undefined && {
      protocolVersion: extra.channel.protocolVersion,
    }),
    toolMarkedRequiresUser: extra.channel?.toolMarkedRequiresUser ?? false,
    ...(extra.operator !== undefined && { operator: extra.operator }),
    ...(extra.delegated !== undefined && {
      delegatedBy: extra.delegated.delegatedBy,
      scope: extra.delegated.scope as "pick" | "spend",
    }),
    ...(extra.github !== undefined && { github: extra.github }),
    selfReported: true,
    ...(request.kind === "spend" &&
      typeof body["command"] === "string" && { command: body["command"] }),
    ...(extra.runDir !== undefined && { run: { runDir: extra.runDir } }),
  };
}

/** True when a pending request's body hashes to its id. */
export function verifiedRequest(request: ConfirmRequest): request is KindRequest {
  return (
    (request.kind === "spend" ||
      request.kind === "pick" ||
      request.kind === "write" ||
      request.kind === "policy") &&
    typeof request.body === "object" &&
    request.body !== null &&
    digestOf(request.body) === request.id
  );
}

function asked(request: KindRequest): RequestConfirmation {
  const limits = request.details["useLimits"];
  return {
    kind: request.kind,
    id: request.id,
    summary: Array.isArray(limits) ? [request.summary, ...limits].join("\n") : request.summary,
    confirmCommand: terminalCommand(request.id),
  };
}

/** Exit 8 `confirmation_declined` for a request a person declined. */
export function declined(request: KindRequest): ConfirmationError {
  return new ConfirmationError(
    "confirmation_declined",
    `the ${request.kind} confirmation ${request.id} was declined`,
    asked(request),
  );
}

/** Exit 8 `confirmation_declined`, with the request saved for `assetgrove confirm <id>`. */
async function declinedPending(
  request: KindRequest,
  gate: ConfirmGate,
): Promise<ConfirmationError> {
  await savePending(gate.settings.stateDir, request);
  return declined(request);
}

/**
 * The confirmation of a request, from the first source that has one (see the module comment).
 * `prior` names a confirmation an earlier request gave that covers this one (apply's plan).
 * `runDir` is a spend's run directory: a stored record pays only for the run it is bound to (its
 * first run binds it) until that run finishes, and a new record is bound to `runDir`.
 * Throws exit 8 when no one confirmed, exit 2 for a headless or delegated pick that names no
 * candidate. A
 * request a person declined is saved as pending, so `assetgrove confirm <id>` can still confirm it.
 */
export async function requireConfirmation(
  request: KindRequest,
  gate: ConfirmGate,
  options: {
    prior?: () => Promise<ConfirmationRecord | undefined>;
    runDir?: string;
    /** Only a person clears it: headless settings do not (a borderline policy request). */
    person?: boolean;
    /** No delegation answers it either: only a person at a prompt or `assetgrove confirm` does. */
    undelegated?: boolean;
    /** No stored record answers it: a spend batch takes its stored answer itself, once. */
    fresh?: boolean;
  } = {},
): Promise<ConfirmationRecord> {
  const { settings, prompt } = gate;
  const { runDir } = options;
  const bound = runDir !== undefined ? { runDir } : {};
  const batch = request.entries;
  const named =
    batch !== undefined
      ? namedBatch(request) !== undefined
      : typeof request.body["candidate"] === "string";
  if (settings.mode === "headless" && options.person !== true) {
    if (request.kind === "pick" && !named)
      throw new InputError(
        batch !== undefined
          ? `a headless batch pick must name every entry's candidate (entry ${batch.findIndex((e) => e.candidate === null) + 1} names none; headless settings choose nothing)`
          : "a headless pick must name its candidate: pass --candidate <id> (headless settings choose nothing)",
      );
    const record = recordOf(request, "headless", {
      ...(settings.headless && { operator: settings.headless.operator }),
      ...bound,
    });
    await writeConfirmation(settings.configDir, record);
    return record;
  }
  const assetRequest = request.kind === "pick" || request.kind === "write";
  const stored = options.fresh
    ? undefined
    : await readConfirmation(settings.configDir, request.kind, request.id);
  if (stored !== undefined) {
    // An inline answer belongs to the prompt that received it. A later call only saw a file.
    // The separate confirm command has its own method, terminal, intended for replay.
    if (
      assetRequest &&
      !(
        stored.method === "elicitation" &&
        prompt?.formAssetDigest !== undefined &&
        prompt.formAssetDigest === digestOf(stored)
      ) &&
      !["terminal", "headless", "delegated", "github"].includes(stored.method)
    ) {
      return { ...stored, method: "self-reported", selfReported: true };
    }
    if (runDir === undefined) return stored;
    if (bindingAllows(stored.run, runDir)) {
      const record = { ...stored, run: stored.run ?? { runDir } };
      if (stored.run === undefined) await writeConfirmation(settings.configDir, record);
      return record;
    }
  }
  const prior = await options.prior?.();
  if (prior !== undefined) return prior;
  const scope = scopeOf(request);
  const delegation =
    scope !== undefined && options.undelegated !== true
      ? delegationFor(settings, scope)
      : undefined;
  if (scope !== undefined && delegation !== undefined) {
    // The agent answers for the person who delegated it, so it must name what it chose.
    if (request.kind === "pick" && !named)
      throw new InputError(
        batch !== undefined
          ? `a delegated batch pick must name every entry's candidate (entry ${batch.findIndex((e) => e.candidate === null) + 1} names none; a delegation chooses nothing)`
          : "a delegated pick must name its candidate: pass --candidate <id> (a delegation chooses nothing)",
      );
    const record = recordOf(request, "delegated", {
      delegated: delegatedFields(delegation, scope, gate.client),
      ...bound,
    });
    await writeConfirmation(settings.configDir, record);
    return record;
  }
  const chooses = batch !== undefined ? prompt?.chooseBatch : prompt?.choose;
  if (prompt && (named || request.kind !== "pick" || chooses)) {
    let choice: string | undefined;
    let choices: string[] | undefined;
    if (request.kind === "pick" && !named && batch !== undefined) {
      choices = await prompt.chooseBatch!(request);
      if (choices === undefined) throw await declinedPending(request, gate);
    } else if (request.kind === "pick" && !named) {
      choice = await prompt.choose!(request);
      if (choice === undefined || choice === "none") throw await declinedPending(request, gate);
    } else if (!(await prompt.confirm(request))) throw await declinedPending(request, gate);
    const channel = prompt.recordFields?.(request);
    const record = recordOf(request, prompt.method, {
      ...(choice !== undefined && { choice }),
      ...(choices !== undefined && { choices }),
      ...(channel && { channel }),
      ...bound,
    });
    await writeConfirmation(settings.configDir, record);
    if (assetRequest && prompt.method === "elicitation") prompt.formAssetDigest = digestOf(record);
    return record;
  }
  await savePending(settings.stateDir, request);
  if (settings.githubApproval !== undefined) {
    // The person approves the request as written, so it must name what it chose.
    if (request.kind === "pick" && !named)
      throw new InputError(
        batch !== undefined
          ? `a batch pick approved on GitHub must name every entry's candidate (entry ${batch.findIndex((e) => e.candidate === null) + 1} names none)`
          : "a pick approved on GitHub must name its candidate: pass --candidate <id>",
      );
    const github = await confirmOnGithub(
      request,
      settings.githubApproval,
      asked(request),
      settings.stateDir,
    );
    const record = recordOf(request, "github", { github, ...bound });
    await writeConfirmation(settings.configDir, record);
    return record;
  }
  const confirmation = asked(request);
  throw new ConfirmationError(
    "confirmation_required",
    `${confirmation.summary} needs a person's confirmation; run: ${confirmation.confirmCommand}`,
    confirmation,
  );
}
