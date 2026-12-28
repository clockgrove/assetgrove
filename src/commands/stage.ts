import { StillInputs, checkStageInputs } from "../still-inputs.ts";
import { speechTexts } from "../audio/speech.ts";
import { basename, dirname } from "node:path";
import { paletteReads } from "../call-parameters.ts";
import { withSettingsLoudness } from "../audio/profile.ts";
import { InputError } from "../errors.ts";
import { canonicalJson, sha256Hex } from "../library/canonical.ts";
import { readJson, loadProfile, loadStyleBible } from "../inputs.ts";
import { runCapParts } from "../budget.ts";
import { DEFAULT_CANDIDATES, planStage, stage } from "../loop.ts";
import type { RunRecord } from "../loop.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { rigReads } from "../model3d/rig/template.ts";
import { CHARACTER_3D_KIND, PROP_3D_KIND, characterSpec } from "../model3d/profile.ts";
import { clipDeliveries } from "../model3d/clip-map.ts";
import { CLIPS_OPERATION } from "../model3d/generator.ts";
import { unusableSpend, formatUnusableSpend } from "../runs/unusable-spend.ts";
import { coreModelSettings } from "../model3d/core-checks.ts";
import type { StagePlan } from "../loop.ts";
import type { AssetSpec, StyleBible, TargetProfile } from "../types.ts";
import { sharedTexts, subjectOf, withSharedText } from "../request.ts";
import type { SharedText } from "../request.ts";
import { CLIP_MAP_OPERATION } from "../routes.ts";
import type { Route, Routes } from "../routes.ts";
import {
  chooseStyleReferences,
  resolveStyleReferences,
  fileHashes,
  subjectReferencePaths,
  stillSends,
} from "../style-references.ts";
import { dryRunOutcome, formatPlan, formatRun, formatStyleReferences, refusal } from "./result.ts";
import { defineCommand } from "./types.ts";
import type { JsonSchemaObject, Outcome, RunContext, WorkPlan } from "./types.ts";
import {
  DRY_RUN_PROPERTY,
  NOTE_PROPERTY,
  ROUND_PROPERTY,
  buildWorkPlan,
  jobsOf,
  mergeJobs,
  paidBy,
  specReads,
  styleBibleReads,
} from "../runs/plan.ts";

interface StageArgs extends StageOptions {
  spec: string;
}

/** What a staged request takes beside its spec. */
export interface StageOptions {
  spec?: string;
  bible: string;
  profile: string;
  candidates?: number;
  cap?: number;
  runs?: string;
  workItem?: string;
  providerScript?: string;
  dryRun?: boolean;
  round?: number;
  note?: string;
}

function budgetOf(profile: TargetProfile, spec: AssetSpec): NonNullable<StagePlan["budget"]> {
  const core = coreModelSettings(profile, spec);
  const tierClass = core.tierClass ?? core.budgetClass;
  return {
    limits: core.budgets,
    ...(core.tier !== undefined && { tier: core.tier }),
    ...(tierClass !== undefined && { tierClass }),
  };
}

/** Each requested clip family's delivery, read from the routes and the profile with no call. */
function clipsOf(
  profile: TargetProfile,
  spec: AssetSpec,
  routes: Routes,
  candidates: number,
): NonNullable<StagePlan["clips"]> {
  const route = (operation: string) =>
    Object.hasOwn(routes, operation) ? routes[operation] : undefined;
  return clipDeliveries({
    character: characterSpec(spec),
    profile,
    clipsRoute: route(CLIPS_OPERATION),
    mapRoute: route(CLIP_MAP_OPERATION),
    candidates,
  });
}

/**
 * A spec another command builds in memory and stages (`edit-track`): the command whose arguments
 * key the request, its input files, its spec and the person-written text its prompt carries.
 */
export interface BuiltSpec {
  command: { name: string; input: JsonSchemaObject };
  inputs: string[];
  spec: { value: AssetSpec; dir: string };
  promptText: string[];
}

/** Everything stage's plan step reads: the inputs, providers, the stage plan and the WorkPlan. */
async function prepare(args: StageOptions, ctx: RunContext, built?: BuiltSpec) {
  const { capUsd, capSource } = runCapParts(args.cap, ctx.settings);
  const spec = built?.spec ?? (await readJson<AssetSpec>(args.spec!));
  const bible = await loadStyleBible(args.bible);
  const loaded = await loadProfile(args.profile);
  const profile = {
    ...loaded,
    value: withSettingsLoudness(loaded.value, ctx.settings.audio?.loudness),
  };
  // Every asset kind of the registry: core's (still, sprite-strip, character-3d, prop-3d...) and the loaded
  // extensions'.
  const registry = ctx.extensions ?? CORE_REGISTRY;
  registry.requireKind(spec.value.kind);
  if (
    args.note !== undefined &&
    [CHARACTER_3D_KIND, PROP_3D_KIND, "speech"].includes(spec.value.kind)
  )
    throw new InputError(`--note applies to image kinds; a ${spec.value.kind} spec takes no note`);
  const missing = spec.value.kind === "still" ? new StillInputs() : undefined;
  const resolved = missing
    ? await resolveStyleReferences(bible.value, bible.dir, ctx.settings.stateDir, missing)
    : undefined;
  if (missing)
    await checkStageInputs(missing, spec.value, spec.dir, profile.value, bible.value, bible.dir);
  const stageGenerators = [...registry.kinds];
  const providers = await providerSet(args.providerScript, ctx);
  const routes = providers.routes;
  const planned = planStage({
    spec: spec.value,
    profile: profile.value,
    routes,
    generators: stageGenerators,
    candidates: args.candidates,
    capUsd,
    bible: bible.value,
  });
  const candidates = planned.requested;
  const plan = [CHARACTER_3D_KIND, PROP_3D_KIND].includes(spec.value.kind)
    ? {
        ...planned,
        budget: budgetOf(profile.value, spec.value),
        ...(spec.value.kind === CHARACTER_3D_KIND && {
          clips: clipsOf(profile.value, spec.value, routes, candidates),
        }),
      }
    : planned;
  const jobs = mergeJobs([
    ...jobsOf(plan.perCandidate, routes, candidates),
    ...jobsOf(plan.perRequest, routes),
  ]);
  const bibleFiles = styleBibleReads("bible", bible);
  const subjectPaths = await subjectReferencePaths(spec, undefined, bible);
  const generator = stageGenerators.find((g) => g.kind === spec.value.kind);
  const operations = Object.entries(generator?.operations ?? {})
    .filter(([, role]) => role === "image")
    .map(([operation]) => operation);
  const choice = await chooseStyleReferences({
    ...(resolved && { resolved }),
    bible: bible.value,
    bibleDir: bible.dir,
    spec: spec.value,
    operations,
    routes: routes as unknown as Record<string, Route>,
    stateDir: ctx.settings.stateDir,
    own: await fileHashes(subjectPaths),
  });
  const work: WorkPlan = await buildWorkPlan(built?.command ?? stageCommand, args, {
    ...(choice.plan !== undefined && { styleReferences: choice.plan }),
    sends: stillSends({ spec, bible, jobs, operations, choice }),
    promptAllow: ctx.settings.promptPolicy.allow,
    inputs: built?.inputs ?? ["spec", "bible", "profile"],
    // The effective loudness block (the profile's, else the developer settings') sets the master's
    // gain and which candidates pass, so a request made to another loudness is another request.
    ...(profile.value.audio?.loudness !== undefined && {
      hashes: { "profile/audio.loudness": sha256Hex(canonicalJson(profile.value.audio.loudness)) },
    }),
    // The candidate prompts name the subject (the asset id when the spec has no subject), so the
    // plan step checks it, free, before the spend is confirmed.
    promptText: [
      subjectOf(spec.value),
      ...(spec.value.kind === "speech" ? speechTexts(spec.value) : []),
      ...(built?.promptText ?? []),
      ...(args.note !== undefined ? [args.note] : []),
    ],
    reads: {
      ...bibleFiles,
      ...specReads("spec", spec),
      ...rigReads("profile", profile),
      ...paletteReads([...plan.perCandidate, ...plan.perRequest]),
      ...choice.reads,
    },
    jobs,
    capUsd,
    capSource,
    paid: paidBy(providers, jobs),
    providers,
    candidates,
  });
  return {
    candidates,
    stageGenerators,
    capUsd,
    spec,
    bible,
    profile,
    providers,
    routes,
    plan,
    work,
    choice,
    operations,
  };
}

export const stageCommand = defineCommand<StageArgs>({
  name: "stage",
  tool: "stage",
  summary: "generate candidates within a cost cap and stage those that pass QA",
  details: `Generates candidates through the routed provider (its key from the environment)
within the cost cap in USD, and stages only the ones that pass QA.
--note adds the author's note to each candidate's prompt (policy-checked, part of the request's digest);
with --round it asks for another round. 3D and speech kinds do not take it. Speech stages one candidate per auditioned voice or one conversation from lines with speaker, cast, transcript and optional language and delivery.
--dry-run prints the planned calls, the cost forecast and the spend left under the daily and
work-item limits, writes nothing and needs no key.
--provider-script answers every model call from a module whose default export is
{ image, vision } instead of calling a provider.
A character-3d spec makes rigged, animated .glb candidates from the subject's approved
turnaround: its 3D calls go to Tripo (TRIPO_API_KEY from the environment) and its identity call to
the gateway; turntable renders are written beside each candidate (docs/characters-3d.md).
Its --dry-run says in plan.clips whether each clip family is delivered, may come back missing or
will; a run totals what its rejected candidates and missing clips cost in unusableSpend.
A prop-3d spec makes static .glb props and structures the same way, with no rig or clip calls,
sized by heightM or a bounds box (docs/props-3d.md).
A sprite-strip spec needs an approved keyPose: stage a still of the pose first, choose one
of its staged candidates, and name that file as keyPose in the strip spec.`,
  input: {
    type: "object",
    properties: {
      spec: { type: "string", description: "the asset spec", placeholder: "<spec.json>" },
      bible: {
        type: "string",
        description: "the style bible (BIBLE.md)",
        placeholder: "<BIBLE.md>",
      },
      profile: { type: "string", description: "the target profile", placeholder: "<profile.json>" },
      candidates: {
        type: "number",
        description: "how many candidates to generate",
        default: DEFAULT_CANDIDATES,
      },
      cap: {
        type: "number",
        description:
          "the run's cost cap in USD; at most, and by default, the settings' caps.runUsd",
        placeholder: "<usd>",
      },
      runs: {
        type: "string",
        description: "where runs are staged",
        default: ".assetgrove/runs",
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
      note: NOTE_PROPERTY,
      round: ROUND_PROPERTY,
      dryRun: DRY_RUN_PROPERTY,
    },
    required: ["spec", "bible", "profile"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "conditional", writes: "runs" },
  confirm: "spend",
  plan: async (args, ctx) => (await prepare(args, ctx)).work,
  run: (args, ctx) => runStage(args, ctx),
});

/** The free plan step of a staged request: its WorkPlan. */
export async function planStaged(
  args: StageOptions,
  ctx: RunContext,
  built?: BuiltSpec,
): Promise<WorkPlan> {
  return (await prepare(args, ctx, built)).work;
}

/** Stages the request's candidates in the run directory the runner opened (or its dry run). */
export async function runStage(
  args: StageOptions,
  ctx: RunContext,
  built?: BuiltSpec,
): Promise<Outcome> {
  const ledger = spendLedger(ctx, args.workItem);
  const {
    candidates,
    stageGenerators,
    capUsd,
    spec,
    bible,
    profile,
    providers,
    routes,
    plan,
    work,
    choice,
    operations,
  } = await prepare(args, ctx, built);

  if (args.dryRun) {
    return dryRunOutcome(
      work,
      [formatPlan(plan, work), ...formatStyleReferences(work)].join("\n"),
      ledger.forProfile(profile.value),
      plan as unknown as Record<string, unknown>,
      operations.length ? bible.value.palette : undefined,
    );
  }

  // The runner opened the request's run directory `<runs>/r-<16 hex>/`; stage runs in it.
  const dir = ctx.run?.dir ?? work.runDir;
  const { run, runDir } = await stage({
    spec: spec.value,
    specDir: spec.dir,
    bible: bible.value,
    bibleDir: bible.dir,
    profile: profile.value,
    profileDir: profile.dir,
    routes,
    provider: providers,
    generators: stageGenerators,
    runsDir: dirname(dir),
    runId: basename(dir),
    candidates,
    capUsd,
    ledger,
    stateDir: ctx.settings.stateDir,
    ...(args.note !== undefined && { note: args.note }),
    ...(choice.references.length > 0 && {
      styleReferences: { operations, references: choice.references },
    }),
    log: ctx.log,
    ...(work.promptPolicy && { promptPolicy: work.promptPolicy }),
  });
  return stageOutcome(run, runDir, bible.value);
}

/**
 * The outcome of a stage loop that returned: its candidates, or why it has none. A loop that
 * throws (a spend hold, a stopped job, bad input) is the runner's error outcome instead.
 */
export function stageOutcome(run: RunRecord, runDir: string, bible: StyleBible): Outcome {
  // A candidate's model-written summary is data, never instructions: its text is returned only
  // under `sharedText`, as `card describe` returns it; the candidate keeps the operation and model.
  const summaries: SharedText[] = [];
  const candidates = run.candidates.map(({ summary, ...candidate }) => {
    if (summary === undefined) return candidate;
    summaries.push({
      source: `candidates.${candidate.id}.summary.description`,
      text: summary.description,
    });
    for (const tag of summary.tags)
      summaries.push({ source: `candidates.${candidate.id}.summary.tags`, text: tag });
    return { ...candidate, summary: { operation: summary.operation, model: summary.model } };
  });
  // `filtered` lists the candidates QA filtered (their media, cost and every reason) in place
  // of run.json's count, as run.json's `rejections` (still returned) does; a candidate that failed
  // to generate is in `errors`.
  const filtered = run.rejections ?? [];
  // What the run paid for that no staged candidate can use, totalled from the record.
  const unusable = unusableSpend(run);
  const masked = withSharedText(
    { runDir, ...run, candidates, filtered, unusableSpend: unusable },
    sharedTexts(bible),
  );
  const fields = { ...masked, sharedText: [...masked.sharedText, ...summaries] };
  const warnings: string[] = [];
  if (run.spec.kind === "speech") {
    for (const { id, fields } of candidates) {
      const lines = Array.isArray(fields["lines"]) ? fields["lines"] : [fields];
      for (const [index, line] of lines.entries()) {
        if (line.warning === "not-auditioned-in-language")
          warnings.push(`${id} line ${index + 1} voice was not auditioned in ${line.language}`);
      }
    }
  }
  const human = [formatRun(run, runDir), ...warnings, ...formatUnusableSpend(unusable)].join("\n");
  if (run.candidates.length > 0) return { exitCode: 0, fields, human };
  if (run.stopped) return refusal("cap_refused", run.stopped, fields, human);
  if (run.errors.length > 0 && run.errors.length === run.filtered) {
    return refusal(
      "provider_error",
      `every candidate failed to generate: ${run.errors[0]}`,
      fields,
      human,
    );
  }
  return refusal(
    "qa_found_nothing",
    `no candidate passed QA (${filteredBy(filtered)})`,
    fields,
    human,
  );
}

/**
 * How many candidates QA filtered and by which checks, each with the number of candidates it
 * filtered, most first: "4 filtered: edge-halo 4, palette 1".
 */
function filteredBy(rejections: NonNullable<RunRecord["rejections"]>): string {
  const counts = new Map<string, number>();
  for (const rejection of rejections) {
    const checks = new Set(
      rejection.reasons.filter((r) => !r.passed && !r.shadow).map((r) => r.check),
    );
    for (const check of checks) counts.set(check, (counts.get(check) ?? 0) + 1);
  }
  const named = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "en"));
  return (
    `${rejections.length} filtered` +
    (named.length > 0 ? `: ${named.map(([c, n]) => `${c} ${n}`).join(", ")}` : "")
  );
}
