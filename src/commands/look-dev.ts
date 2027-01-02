import { currentPromptPolicy } from "../runs/journal.ts";
import { basename, dirname } from "node:path";
import { readJson, readModel, loadProfile, loadStyleBible } from "../inputs.ts";
import {
  lookDev,
  lookdevPaths,
  lookdevSides,
  lookdevViewCalls,
  planLookdev,
  prepareLookdevModel,
} from "../model3d/lookdev/command.ts";
import { parseGlb } from "../model3d/glb.ts";
import { sha256 } from "../request.ts";
import { runCapParts } from "../budget.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { rigReads } from "../model3d/rig/template.ts";
import { lookdevSettings } from "../model3d/lookdev/settings.ts";
import type { AssetSpec } from "../types.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import { isStripKind } from "../frames.ts";
import { checkLikeness, subjectOf } from "../request.ts";
import { subjectBibleReferences } from "../model3d/views.ts";
import { readProvenance } from "../model3d/rig/command.ts";
import { checkCommandSpec } from "../kind-schemas.ts";
import { dryRunOutcome, formatRun, refusal, withPolicyCalls, formatCalls } from "./result.ts";
import { defineCommand } from "./types.ts";
import type { RunContext } from "./types.ts";
import {
  DRY_RUN_PROPERTY,
  ROUND_PROPERTY,
  buildWorkPlan,
  jobsOf,
  paidBy,
  specReads,
  styleBibleReads,
} from "../runs/plan.ts";

interface LookDevArgs {
  model: string;
  provenance: string;
  spec: string;
  bible: string;
  profile: string;
  cap?: number;
  runs?: string;
  workItem?: string;
  providerScript?: string;
  dryRun?: boolean;
  round?: number;
}

/** Look-dev's plan step: its inputs, providers, look-dev plan and WorkPlan, with no call. */
async function prepare(args: LookDevArgs, ctx: RunContext) {
  const spec = await readJson<AssetSpec>(args.spec);
  const bible = await loadStyleBible(args.bible);
  checkLikeness(
    spec.value,
    !isStripKind(spec.value.kind, ctx.extensions ?? CORE_REGISTRY),
    bible.value.lockedSubjects?.includes(subjectOf(spec.value)),
  );
  const profile = await loadProfile(args.profile);
  // Before any paid call: every spec value the layout names, which pick hands off with, is set.
  checkCommandSpec(spec.value, profile.value, ctx.extensions ?? CORE_REGISTRY, true);
  const providers = await providerSet(args.providerScript, ctx);
  const routes = providers.routes;
  const { capUsd, capSource } = runCapParts(
    args.cap,
    ctx.settings,
    planLookdev(profile.value, routes).capUsd,
  );
  // The view calls of the references that declare no view are part of the forecast.
  const plan = planLookdev(
    profile.value,
    routes,
    capUsd,
    lookdevViewCalls(spec.value, bible.value, routes),
  );
  const jobs = jobsOf(plan.calls, routes);
  // The groom prompts name each season the profile declares and carry its traits.
  const look = lookdevSettings(profile.value);
  lookdevPaths(spec.value, look);
  const { seasons, traits } = look;
  // A forecast still works with a placeholder model. For a real GLB, include
  // the same external inputs in confirmation, dry runs and reuse decisions.
  const model = args.dryRun
    ? await readModel(args.model).catch(() => undefined)
    : await readModel(args.model);
  const sides = model
    ? await lookdevSides(
        parseGlb(model.bytes, ["EXT_meshopt_compression"]),
        model.path,
        sha256(model.bytes),
      )
    : [];
  const work = await buildWorkPlan(lookDevCommand, args, {
    // Renders of the model, and the subject's own references, go to the restyling and view calls;
    // the rest of the bible stays.
    sends: [
      { path: args.model },
      ...subjectBibleReferences(spec.value, bible.value, { byLook: true }).map((r) => ({
        path: r.path,
        baseDir: bible.dir,
      })),
    ],
    promptAllow: ctx.settings.promptPolicy.allow,
    inputs: ["model", "provenance", "spec", "bible", "profile"],
    hashes: Object.fromEntries(
      sides.map(({ name, bytes }) => [`model.images.${name}`, sha256(bytes)]),
    ),
    reads: {
      ...styleBibleReads("bible", bible),
      ...specReads("spec", spec),
      ...rigReads("profile", profile),
    },
    // The look-dev prompts name the subject (the asset id when the spec has no subject), so the
    // plan step checks it, free, before the spend is confirmed.
    promptText: [
      subjectOf(spec.value),
      ...(seasons ?? []).flatMap((season) => [season, traits[season] ?? ""]),
    ],
    jobs,
    capUsd,
    capSource,
    paid: paidBy(providers, jobs),
    providers,
    candidates: 1,
  });
  const provenance =
    !args.dryRun && model ? await readProvenance(args.provenance, model) : undefined;
  return { spec, bible, profile, providers, routes, capUsd, plan, work, model, provenance };
}

export const lookDevCommand = defineCommand<LookDevArgs>({
  name: "look-dev",
  tool: "look_dev",
  summary: "give a picked 3D character its look: base colour, fur groom maps and eyes",
  details: `Repaints a picked character's base colour on its own UVs in the look the bible's approved
references define (restyled renders projected back onto the model), writes fur groom maps
(length, direction, density) and tint textures per season the profile declares
(model3d.groom), gives the eyes their own glossy material and mask, and checks them: the
maps' zero-length masks, map-driven shell-fur renders, UV seams, the eyes' catch-light at the
closest zoom and the identity lock. Before-and-after renders beside the approved turnaround
are written for the person who approves; pick hands the result off. The cap defaults to
model3d.lookdev.capUsd or $3 and is reserved before any call (docs/look-dev.md).`,
  input: {
    type: "object",
    properties: {
      model: { type: "string", description: "the character model", placeholder: "<model.glb>" },
      provenance: {
        type: "string",
        description: "the model's provenance",
        placeholder: "<provenance.json>",
      },
      spec: { type: "string", description: "the asset spec", placeholder: "<spec.json>" },
      bible: {
        type: "string",
        description: "the style bible (BIBLE.md)",
        placeholder: "<BIBLE.md>",
      },
      profile: { type: "string", description: "the target profile", placeholder: "<profile.json>" },
      cap: {
        type: "number",
        description:
          "the run's cost cap in USD; defaults to the profile's look-dev cap, at most the settings' caps.runUsd",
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
      round: ROUND_PROPERTY,
      dryRun: DRY_RUN_PROPERTY,
    },
    required: ["model", "provenance", "spec", "bible", "profile"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "conditional", writes: "runs" },
  confirm: "spend",
  async plan(args, ctx) {
    const { work, model, provenance, spec, profile } = await prepare(args, ctx);
    if (model && provenance) {
      await prepareLookdevModel({
        model,
        provenance,
        spec: spec.value,
        profile: profile.value,
        profileDir: profile.dir,
      });
    }
    return work;
  },
  async run(args, ctx) {
    const ledger = spendLedger(ctx, args.workItem);
    const { spec, bible, profile, providers, routes, capUsd, plan, work, model, provenance } =
      await prepare(args, ctx);
    if (args.dryRun) {
      const calls = withPolicyCalls(work, plan.calls);
      const human = [
        `look-dev: ${calls.length} call(s)`,
        ...formatCalls(work, calls),
        `  seasons: ${plan.seasons.join(", ")}`,
      ].join("\n");
      return dryRunOutcome(work, human, ledger, { ...plan, calls });
    }
    // The runner opened the request's run directory `<runs>/r-<16 hex>/`; look-dev runs in it.
    const dir = ctx.run?.dir ?? work.runDir;
    const promptPolicy = currentPromptPolicy(work.promptPolicy);
    const { run, runDir, passed } = await lookDev({
      model: model!,
      provenance: provenance!,
      spec: spec.value,
      specDir: spec.dir,
      bible: bible.value,
      bibleDir: bible.dir,
      profile: profile.value,
      profileDir: profile.dir,
      routes,
      provider: providers,
      ledger,
      runsDir: dirname(dir),
      runId: basename(dir),
      capUsd,
      stateDir: ctx.settings.stateDir,
      log: ctx.log,
      ...(promptPolicy && { promptPolicy }),
    });
    const fields = { runDir, ...run };
    const human = formatRun(run, runDir);
    if (passed) return { exitCode: 0, fields, human };
    return refusal(
      "qa_found_nothing",
      "the looked-dev model did not pass its checks",
      fields,
      human,
    );
  },
});
