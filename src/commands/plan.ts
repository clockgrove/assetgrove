import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadProfile, readJson } from "../inputs.ts";
import { readConfirmation, writeConfirmation } from "../confirm/records.ts";
import { framesOf, isStripKind } from "../frames.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import { loadBible } from "../bible.ts";
import { styleBibleOf } from "../bible-view.ts";
import { IDENTITY_CAST_OPERATION, PROMPT_POLICY_OPERATION } from "../routes.ts";
import type { Route } from "../routes.ts";
import { StillInputs } from "../still-inputs.ts";
import {
  takesEditStyle,
  chooseStyleReferences,
  resolveStyleReferences,
  localStyleAssets,
} from "../style-references.ts";
import { localMarkOf } from "../local-use.ts";
import type { RefusedLocalImage } from "../local-use.ts";
import {
  leftOutImages,
  planJobs,
  plannedReferenceHashes,
  savePlan,
  withoutLocalStyle,
} from "../planning.ts";
import type { SavedPlan } from "../planning.ts";
import { ProviderSet, planningContext, providerSet, spendLedger } from "../providers/index.ts";
import {
  DRY_RUN_PROPERTY,
  ROUND_PROPERTY,
  RUNS_PROPERTY,
  bibleReads,
  specReads,
  buildWorkPlan,
  paidBy,
  routesOf,
} from "../runs/plan.ts";
import type { PlanJob } from "../runs/plan.ts";
import type { AssetSpec } from "../types.ts";
import { dryRunOutcome, formatWork } from "./result.ts";
import { defineCommand } from "./types.ts";
import type { RunContext, WorkPlan } from "./types.ts";

/** The plan command's compiler record in its run directory. */
export const COMPILER_FILE = "compiler.json";

interface PlanArgs {
  spec: string;
  bible: string;
  profile: string;
  out: string;
  brief?: string;
  runOptions?: string;
  template?: string;
  identityMode?: string;
  workItem?: string;
  providerScript?: string;
  dryRun?: boolean;
  round?: number;
  runs?: string;
}

/** The images a plan leaves out, each with the route of the planned generation call. */
async function leftOutOf(
  args: PlanArgs,
  jobs: readonly PlanJob[],
  stateDir: string,
  includeStripStyles: boolean,
): Promise<RefusedLocalImage[]> {
  // The planned call's route: the first job that is not the prompt-policy check.
  const job = jobs.find((j) => j.operation !== PROMPT_POLICY_OPERATION);
  const spec = await readJson<AssetSpec>(args.spec);
  const doc = await loadBible(args.bible);
  const route = routesOf(job ? [job] : jobs).join(", ");
  // Include local library assets omitted from configured strip edits too.
  const assets =
    isStripKind(spec.value.kind, CORE_REGISTRY) && !includeStripStyles
      ? []
      : await localStyleAssets(styleBibleOf(doc), doc.dir, stateDir);
  return [
    ...leftOutImages(
      doc,
      spec.value,
      route,
      jobs.some((j) => j.operation === IDENTITY_CAST_OPERATION),
    ),
    ...assets.map((image) => ({ ...image, command: "plan", route })),
  ];
}

const withLeftOut = (leftOut: RefusedLocalImage[]) => (leftOut.length > 0 ? { leftOut } : {});

/** The plan step: every call plan and the apply after it can make, forecast from the routes alone. */
async function prepare(args: PlanArgs, ctx: RunContext) {
  const spec = await readJson<AssetSpec>(args.spec);
  const profile = await loadProfile(args.profile);
  const providers = await providerSet(args.providerScript, ctx);
  const doc = await loadBible(args.bible);
  const bible = withoutLocalStyle(styleBibleOf(doc));
  const missing =
    framesOf(spec.value?.kind, ctx.extensions ?? CORE_REGISTRY) === "single"
      ? new StillInputs()
      : undefined;
  const resolved = missing
    ? await resolveStyleReferences(bible, doc.dir, ctx.settings.stateDir, missing)
    : undefined;
  const forecast = await planJobs(
    {
      biblePath: args.bible,
      specPath: args.spec,
      profilePath: args.profile,
      ...(args.brief && { briefPath: args.brief }),
      ...(args.runOptions && { runOptionsPath: args.runOptions }),
      ...(args.template && { templatePath: args.template }),
      ...(args.identityMode && { identityMode: args.identityMode }),
      provider: providers,
      runCapUsd: ctx.settings.caps.runUsd,
      promptAllow: ctx.settings.promptPolicy.allow,
      ...(ctx.extensions && { kinds: ctx.extensions }),
      ...(ctx.settings.audio?.loudness && { audioLoudness: ctx.settings.audio.loudness }),
    },
    missing,
  );
  // The apply after this plan runs its own prompt-policy check first: buildWorkPlan forecasts it
  // too, with its readings, and its second call when the compiler can write model-written text.
  const compiles = forecast.jobs.some((j) => j.operation === "compiler");
  const jobs = forecast.jobs;
  const strip = isStripKind(spec.value.kind, ctx.extensions ?? CORE_REGISTRY);
  const includeStripStyles = takesEditStyle(providers.routes.edit);
  const choice = await chooseStyleReferences({
    bible,
    ...(resolved && { resolved }),
    bibleDir: doc.dir,
    spec: spec.value,
    operations: strip && !includeStripStyles ? [] : ["planned"],
    routes: { planned: (strip ? providers.routes.edit : providers.routes.still) as Route },
    stateDir: ctx.settings.stateDir,
    own:
      strip && !includeStripStyles ? [] : await plannedReferenceHashes(doc, spec.value, spec.dir),
  });
  // A local image is neither sent nor read into the request: it is listed in the result instead.
  const bibleFiles = Object.fromEntries(
    Object.entries(await bibleReads("bible", args.bible)).filter(
      ([, path]) => localMarkOf(path) === undefined,
    ),
  );
  const reads = {
    ...bibleFiles,
    ...specReads("spec", spec),
    ...forecast.reads,
    ...choice.reads,
  };
  const work: WorkPlan = await buildWorkPlan(planCommand, args, {
    ...(choice.plan !== undefined && { styleReferences: choice.plan }),
    inputs: ["spec", "bible", "profile", "brief", "runOptions", "template"],
    reads,
    sends: Object.values(reads).map((path) => ({ path })),
    jobs,
    capUsd: forecast.capUsd,
    ...(forecast.capSource && { capSource: forecast.capSource }),
    paid: paidBy(providers, jobs),
    providers,
    candidates: forecast.candidates,
    promptAllow: ctx.settings.promptPolicy.allow,
    applyPolicy: { modelWritten: compiles },
  });
  return {
    profile,
    work,
    includeStripStyles,
    color: forecast.color,
    ruleFindings: forecast.ruleFindings ?? [],
  };
}

export const planCommand = defineCommand<PlanArgs>({
  name: "plan",
  tool: "plan",
  summary: "compile a reviewable generation plan; never generate images",
  details: `--identity-mode overrides the profile's identity.mode for a character with an identity lock:
shadow (the default) scores candidates beside QA without filtering, enforce filters those below
the threshold, off skips scoring. The forecast includes the scoring calls.
The configured compiler LLM writes prompt and negatives from repository templates.
Without an available LLM, a marked deterministic template fallback is recorded.
The saved plan (assetgrove-plan/1) holds operation names, compiled prompts, input hashes, the
request digest and a hash of the routes, estimates, grants and cap resolved from the developer
settings; --run-options holds candidates, seed, strictness, exploration and capUsd only;
a capUsd there lowers the run's cap below caps.runUsd, never raises it.
The same request again returns the finished run, and writes its saved plan again when the --out
file is gone.
Review the saved plan before apply; this command never generates images.`,
  input: {
    type: "object",
    properties: {
      spec: { type: "string", description: "the asset spec", placeholder: "<spec.json>" },
      bible: { type: "string", description: "the art bible", placeholder: "<BIBLE.md>" },
      profile: { type: "string", description: "the target profile", placeholder: "<profile.json>" },
      out: { type: "string", description: "where the plan is saved", placeholder: "<plan.json>" },
      brief: { type: "string", description: "the generation brief", placeholder: "<brief.json>" },
      runOptions: {
        type: "string",
        description:
          "the run options: candidates, seed, strictness, exploration and capUsd (lowers the cap only)",
        placeholder: "<run-options.json>",
      },
      template: {
        type: "string",
        description: "the prompt template",
        placeholder: "<template.md>",
      },
      identityMode: {
        type: "string",
        description: "override the profile's identity mode",
        placeholder: "<off|shadow|enforce>",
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
      round: ROUND_PROPERTY,
      runs: RUNS_PROPERTY,
      dryRun: DRY_RUN_PROPERTY,
    },
    required: ["spec", "bible", "profile", "out"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "conditional", writes: "out" },
  confirm: "spend",
  plan: async (args, ctx) => (await prepare(args, ctx)).work,
  async replayed(args, fields) {
    // The replayed result reports the first run's planPath: write that file, not this
    // run's --out, which a relative --out from another directory resolves elsewhere.
    const plan = fields["plan"];
    const planPath =
      typeof fields["planPath"] === "string" ? fields["planPath"] : resolve(args.out);
    if (typeof plan === "object" && plan !== null && !existsSync(planPath))
      await savePlan(plan as SavedPlan, planPath);
  },
  async run(args, ctx) {
    if (args.dryRun) {
      const { profile, work, color, ruleFindings, includeStripStyles } = await prepare(args, ctx);
      const outcome = await dryRunOutcome(
        work,
        formatWork("plan", work),
        spendLedger(ctx, args.workItem).forProfile(profile.value),
        undefined,
        color,
      );
      return {
        ...outcome,
        fields: {
          ...outcome.fields,
          ruleFindings,
          ...withLeftOut(
            await leftOutOf(args, work.jobs, ctx.settings.stateDir, includeStripStyles),
          ),
        },
        human: [
          outcome.human,
          ...ruleFindings.map(
            (finding) =>
              `project rule ${finding.rule}: ${finding.asset} (${finding.evidence}) ${finding.status} [${finding.severity}]`,
          ),
        ].join("\n"),
      };
    }
    // The MCP server module is imported here, so start-up never loads the MCP SDK.
    const { generationTool } = await import("../mcp.ts");
    const context = await planningContext(args.providerScript, args.workItem, ctx);
    const includeStripStyles =
      context.provider instanceof ProviderSet && takesEditStyle(context.provider.routes.edit);
    const result = await generationTool(
      "plan",
      {
        spec: args.spec,
        bible: args.bible,
        profile: args.profile,
        out: args.out,
        brief: args.brief,
        runOptions: args.runOptions,
        template: args.template,
        identityMode: args.identityMode,
      },
      {
        ...context,
        ...(ctx.run && { requestDigest: ctx.run.plan.digest }),
      },
    );
    // The compiler call's record (model, route, request ID, cost) stays in the plan command's run
    // directory, which the saved plan's requestDigest names; the plan itself holds none of it.
    if (ctx.run && result["compiler"] !== undefined)
      await writeFile(
        join(ctx.run.dir, COMPILER_FILE),
        `${JSON.stringify(result["compiler"], null, 2)}\n`,
      );
    // The spend confirmation records the saved plan's digest: it covers an apply of this plan only.
    if (ctx.run) {
      const { configDir } = ctx.settings;
      const record = await readConfirmation(configDir, "spend", ctx.run.plan.digest);
      const saved = (result["plan"] as { digest?: unknown } | undefined)?.digest;
      if (record !== undefined && typeof saved === "string")
        await writeConfirmation(configDir, { ...record, savedPlan: saved });
    }
    const out = {
      ...result,
      ...withLeftOut(
        ctx.run
          ? await leftOutOf(args, ctx.run.plan.jobs, ctx.settings.stateDir, includeStripStyles)
          : [],
      ),
    };
    return { exitCode: 0, fields: out, human: JSON.stringify(out, null, 2) };
  },
});
