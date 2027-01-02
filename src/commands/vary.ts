import { currentPromptPolicy } from "../runs/journal.ts";
import { editStyleReferences } from "../style-references.ts";
import {
  isCandidateCrash,
  crashMessage,
  crashRefusal,
  recordCrash,
  type CandidateCrash,
} from "../candidate-error.ts";
import { createHash } from "node:crypto";
import { bindProvenance } from "../provenance-binding.ts";
import { imageSize } from "../image/size.ts";
import { shapedImageRoute } from "../routes.ts";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { Budget, BudgetExceededError, runCapParts } from "../budget.ts";
import { Caller, concurrentCalls } from "../calls.ts";
import { compareRasters, comparisonFields, writeCompareSheet } from "../compare.ts";
import type { CompareRow } from "../compare.ts";
import { writeContactRows } from "../contact.ts";
import { InputError } from "../errors.ts";
import { decodeImage } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import { framesOf } from "../frames.ts";
import { mediaOf } from "../media.ts";
import { modelEditSourceType, embedDigitalSourceType } from "../metadata.ts";
import { readRun, spendProfile } from "../loop.ts";
import type { RunRecord, StagedCandidate } from "../loop.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { compositionLine, loadReference, sha256 } from "../request.ts";
import { ledgerFor } from "../spend.ts";
import type { Provenance } from "../types.ts";
import {
  DRY_RUN_PROPERTY,
  ROUND_PROPERTY,
  RUNS_PROPERTY,
  buildWorkPlan,
  jobOf,
  paidBy,
} from "../runs/plan.ts";
import { dryRunOutcome, formatWork, refusal } from "./result.ts";
import { defineCommand } from "./types.ts";
import type { RunContext } from "./types.ts";

import { prepareWeather, makeWeather } from "./weather.ts";

export const DEFAULT_VARIATIONS = 4;

interface VaryArgs {
  bible?: string;
  versions?: string;
  only?: string;
  palette?: string;
  run: string;
  candidate: string;
  count?: number;
  cap?: number;
  runs?: string;
  workItem?: string;
  providerScript?: string;
  dryRun?: boolean;
  round?: number;
}

/** The file extension a media type names: its subtype, so no format list lives here. */
function extensionOf(mediaType: string): string {
  const subtype = (mediaType.split("/")[1] ?? "").split(/[+;]/)[0] ?? "";
  const clean = subtype.toLowerCase().replace(/[^a-z0-9]/g, "");
  return clean === "jpeg" ? "jpg" : clean || "bin";
}

/** The source run's record and the candidate to vary; refused unless it is an image. */
async function source(
  args: VaryArgs,
  ctx: RunContext,
): Promise<{ run: RunRecord; candidate: StagedCandidate }> {
  const run = await readRun(resolve(args.run)).catch((error: unknown) => {
    throw new InputError(`cannot read the run ${args.run}: it needs a run.json from stage`, {
      cause: error,
    });
  });
  const candidate = (run.candidates ?? []).find((c) => c.id === args.candidate);
  if (candidate === undefined)
    throw new InputError(`run ${args.run} has no candidate "${args.candidate}"`);
  const kinds = ctx.extensions ?? CORE_REGISTRY;
  const media = mediaOf(run.spec.kind, kinds);
  if (media !== undefined && media !== "image")
    throw new InputError(
      `candidate ${candidate.id} is a ${run.spec.kind} candidate, ${media === "audio" ? "an" : "a"} ${media} kind; vary edits images`,
    );
  if (!candidate.mediaType.startsWith("image/"))
    throw new InputError(`candidate ${candidate.id} is ${candidate.mediaType}; vary edits images`);
  if (framesOf(run.spec.kind, kinds) !== "single")
    throw new InputError(
      `candidate ${candidate.id} is a ${run.spec.kind} candidate; vary edits still candidates`,
    );
  return { run, candidate };
}

/** The plan step: the source candidate, the edit calls and the WorkPlan, with no call made. */
async function prepare(args: VaryArgs, ctx: RunContext) {
  const count = args.count ?? DEFAULT_VARIATIONS;
  if (!Number.isInteger(count) || count < 1) throw new InputError(`invalid count: ${count}`);
  const { run, candidate } = await source(args, ctx);
  if (!args.versions && (args.only !== undefined || args.palette !== undefined))
    throw new InputError("--only and --palette require --versions");
  const weather =
    args.versions !== undefined
      ? await prepareWeather(args.versions, run, candidate, args.only, args.palette, args.bible)
      : undefined;
  const providers = await providerSet(args.providerScript, ctx);
  const route = providers.routes["edit"];
  if (!route) throw new InputError('no model route for operation "edit"');
  const { capUsd, capSource } = runCapParts(args.cap, ctx.settings);
  const file = join(resolve(args.run), candidate.file);
  const frame = weather?.before ?? imageSize(await readFile(file));
  const jobs = [jobOf("edit", shapedImageRoute(route, frame), weather?.selected.length ?? count)];
  if (weather) {
    const compare = providers.routes["compare"];
    if (!compare) throw new InputError('no model route for operation "compare"');
    jobs.push(jobOf("compare", compare, weather.selected.length));
  }
  const choice = await editStyleReferences({
    route,
    spec: run.spec,
    stateDir: ctx.settings.stateDir,
    biblePath: args.bible,
    projectFrom: run.specDir,
    ownPaths: weather ? Object.values(weather.reads) : [file],
  });
  const work = await buildWorkPlan(varyCommand, args, {
    spendProfile: () => spendProfile(run),
    promptAllow: ctx.settings.promptPolicy.allow,
    inputs: weather ? ["versions", "bible"] : ["bible"],
    reads: {
      ...(weather ? weather.reads : { candidate: file }),
      ...weather?.styleReads,
      ...choice.reads,
    },
    ...(choice.plan && { styleReferences: choice.plan }),
    ...(weather && { promptInputs: [], promptText: weather.selected.map((v) => v.description) }),
    jobs,
    capUsd,
    capSource,
    paid: paidBy(providers, jobs),
    providers,
    candidates: weather?.selected.length ?? count,
  });
  return { choice, weather, count, run, candidate, file, providers, capUsd, jobs, work };
}

export const varyCommand = defineCommand<VaryArgs>({
  name: "vary",
  tool: "vary",
  summary: "make variations of one staged candidate through the edit route",
  details: `Makes --count (default ${DEFAULT_VARIATIONS}) variations of one still candidate of a staged run, each one
reference-guided edit of the candidate with a fresh seed, within the cost cap in USD. Writes
v<n>.<ext> and its provenance, contact.png and compare.png (each variation against the candidate,
numbers only) to the run directory, and reports each variation's outsideChange. The request
asks for spend once; the same request again returns the finished run (reused true) with no
provider call. Variations are not QA-filtered and are never marked approved.
With --versions <json>, paint the same picked scene at another hour or in other weather
with nothing moved. Names replace --count. Budget one edit and one compare call per name.
Mark lettering boxes in the file (docs/library.md). Redo --only <name> with an optional
--palette <image>. Review compare.png and pick flagged versions individually.
--dry-run prints the planned calls and the forecast, and needs no key.`,
  input: {
    type: "object",
    properties: {
      bible: {
        type: "string",
        description: "style bible for configured edit references (defaults to the project bible)",
      },
      run: { type: "string", description: "the staged run directory", placeholder: "<run>" },
      candidate: { type: "string", description: "the candidate id to vary", placeholder: "<id>" },
      versions: {
        type: "string",
        description: "JSON request with source card, words and named versions",
        placeholder: "<json>",
      },
      only: { type: "string", description: "redo one requested version", placeholder: "<name>" },
      palette: {
        type: "string",
        description: "finished picture for the colour palette",
        placeholder: "<image>",
      },
      count: {
        type: "integer",
        minimum: 1,
        description: "how many variations to make",
        default: DEFAULT_VARIATIONS,
      },
      cap: {
        type: "number",
        description:
          "the run's cost cap in USD; at most, and by default, the settings' caps.runUsd",
        placeholder: "<usd>",
      },
      workItem: {
        type: "string",
        description: "the work item the spend ledger counts against",
        placeholder: "<label>",
      },
      providerScript: {
        type: "string",
        description: "answer every model call from this module instead of a provider",
        placeholder: "<module>",
      },
      runs: RUNS_PROPERTY,
      round: ROUND_PROPERTY,
      dryRun: DRY_RUN_PROPERTY,
    },
    required: ["run", "candidate"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "always", writes: "runs" },
  confirm: "spend",
  plan: async (args, ctx) => (await prepare(args, ctx)).work,
  async run(args, ctx) {
    const { choice, weather, count, run, candidate, file, providers, capUsd, work } = await prepare(
      args,
      ctx,
    );
    const ledger = spendLedger(ctx, args.workItem);
    if (args.dryRun) return dryRunOutcome(work, formatWork("vary", work), ledger);
    if ((weather || choice.plan) && ctx.run && ctx.run.plan.digest !== work.digest)
      return refusal("plan_changed", "the variation inputs changed after confirmation", {}, "");
    const dir = ctx.run?.dir ?? work.runDir;
    const budget = new Budget(capUsd, ledgerFor(ledger, providers, await spendProfile(run)));
    if (weather)
      return makeWeather(
        weather,
        run,
        candidate,
        dir,
        providers,
        budget,
        work,
        ctx,
        choice.references,
      );
    const reference = await loadReference(file, `candidate ${candidate.id}`, ".");
    const before = decodeImage(reference.bytes);
    const prompt = [
      "Reference image 1 is the approved candidate.",
      "Draw a variation of it: keep the subject, identity, design, palette, style, framing and scale; change only incidental detail.",
      compositionLine(before),
      "No text.",
    ].join("\n");
    const editType = modelEditSourceType(candidate.provenance.digitalSourceType);
    const rows: CompareRow[] = [];
    const variations: Array<Record<string, unknown>> = [];
    const shown: Array<{ number: number; image: Raster }> = [];
    const errors: string[] = [];
    const crashes: CandidateCrash[] = [];
    const attempts = Array.from({ length: count }, (_, index) => {
      const caller = new Caller({
        provider: providers,
        budget,
        routes: providers.routes,
        styleReferences: { operations: ["edit"], references: choice.references },
        index,
        log: ctx.log,
      });
      const seed = Number.parseInt(
        createHash("sha256")
          .update(`${basename(dir)}:${candidate.id}:${index}`)
          .digest("hex")
          .slice(0, 8),
        16,
      );
      return { index, caller, seed };
    });
    const edits = await concurrentCalls(
      attempts.map(({ caller, seed }) => async () => {
        try {
          return {
            image: await caller.image("edit", prompt, [reference], seed, { frame: before }),
          };
        } catch (error) {
          return { error };
        }
      }),
    );
    for (const { index, caller, seed } of attempts) {
      const edit = edits[index]!;
      let step = "variation decoding";
      try {
        if ("error" in edit) throw edit.error;
        const image = edit.image;
        const decoded = decodeImage(image.bytes);
        step = "variation output preparation";
        const extension = extensionOf(image.mediaType);
        const name = `v${index + 1}`;
        const bytes = embedDigitalSourceType(image.bytes, image.mediaType, editType);
        await writeFile(join(dir, `${name}.${extension}`), bytes);
        const calls = caller.records;
        const { promptPolicy: _sourcePolicy, ...source } = candidate.provenance;
        // The fixed prompt has no check unless the request supplied text, e.g. a bible.
        const promptPolicy = currentPromptPolicy();
        const provenance: Provenance = {
          ...source,
          ...(promptPolicy && { promptPolicy }),
          route: calls.map((c) => c.route).join(" + "),
          models: [...new Set(calls.map((c) => c.model))],
          prompt,
          parameters: {
            variationOf: {
              run: basename(resolve(args.run)),
              candidate: candidate.id,
              sha256: candidate.sha256,
            },
          },
          seed,
          requestIds: calls.map((c) => c.requestId),
          referenceHashes: calls.flatMap((c) => c.referenceHashes),
          startedAt: calls[0]?.startedAt ?? "",
          finishedAt: calls[calls.length - 1]?.finishedAt ?? "",
          costUsd: calls.reduce((sum, c) => sum + (c.costUsd ?? 0), 0),
          calls,
          digitalSourceType: editType,
        };
        delete provenance.steps;
        await writeFile(
          join(dir, `${name}.provenance.json`),
          `${JSON.stringify(bindProvenance(provenance, bytes), null, 2)}\n`,
        );
        step = "variation comparison";
        const comparison = await compareRasters(before, decoded);
        rows.push({ number: index + 1, comparison });
        shown.push({ number: index + 1, image: decoded });
        variations.push({
          id: name,
          file: `${name}.${extension}`,
          sha256: sha256(bytes),
          ...comparisonFields(comparison),
        });
      } catch (error) {
        if ("image" in edit && isCandidateCrash(error)) {
          const crash = await recordCrash(dir, index + 1, step, error, caller.records);
          crashes.push(crash);
          errors.push(crashMessage(crash));
          continue;
        }
        errors.push(
          `variation ${index + 1}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    const spentUsd = budget.spentUsd;
    const contact = await writeContactRows(
      dir,
      shown.map(({ number, image }) => ({ number, images: [image] })),
      [before],
    );
    const compareSheet = rows.length > 0 ? await writeCompareSheet(dir, rows) : undefined;
    const fields = {
      runDir: dir,
      source: { run: resolve(args.run), candidate: candidate.id },
      spentUsd,
      variations,
      errors,
      ...(contact && { contactSheet: contact.file }),
      ...(compareSheet && { compareSheet: "compare.png" }),
    };
    const human = [
      `${variations.length} of ${count} variation(s) of ${candidate.id}, $${spentUsd.toFixed(4)} spent`,
      ...variations.map((v) => `  ${v["file"]}  outsideChange ${v["outsideChange"]}`),
      ...errors,
    ].join("\n");
    // A spend limit that refused every variation is the command's refusal: exit 3 `cap_refused`.
    const refused = edits.find((e) => "error" in e && e.error instanceof BudgetExceededError);
    if (variations.length === 0 && refused !== undefined && "error" in refused) throw refused.error;
    if (crashes.length === count && crashes[0])
      return refusal("candidate_error", crashRefusal(crashes[0]), fields, human);
    if (variations.length === 0)
      return refusal("provider_error", errors[0] ?? "no variation was made", fields, human);
    return { exitCode: 0, fields, human };
  },
});
