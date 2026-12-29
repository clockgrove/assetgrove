import { statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { Budget, runCapParts } from "../budget.ts";
import { Caller } from "../calls.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import { isStripKind } from "../frames.ts";
import { checkLikeness } from "../request.ts";
import { InputError } from "../errors.ts";
import { declarationOption, readJson, loadProfile } from "../inputs.ts";
import { runMaterials } from "../material/pipeline.ts";
import type { MaterialDerivation } from "../material/pipeline.ts";
import { resolveMaterialProfile } from "../material/profile.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { ledgerFor } from "../spend.ts";
import type { AssetSpec } from "../types.ts";
import { dryRunOutcome, refusal, withPolicyCalls, formatCalls } from "./result.ts";
import { defineCommand } from "./types.ts";
import type { RunContext } from "./types.ts";
import { gateOf } from "../confirm/index.ts";
import {
  DRY_RUN_PROPERTY,
  ROUND_PROPERTY,
  RUNS_PROPERTY,
  buildWorkPlan,
  jobsOf,
  paidBy,
} from "../runs/plan.ts";

interface MaterialsArgs {
  albedo: string;
  spec: string;
  profile: string;
  derivation: string;
  out: string;
  cap?: number;
  workItem?: string;
  digitalSourceType?: string;
  providerScript?: string;
  dryRun?: boolean;
  round?: number;
  runs?: string;
}

/** Whether `path` names a regular file. */
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** A read's name: its path from the profile's directory, `/`-separated, under `profile/`. */
function readName(profileDir: string, path: string): string {
  const rel = relative(profileDir, path);
  return `profile/${(isAbsolute(rel) ? path : rel).split(sep).join("/")}`;
}

/**
 * The files the profile's compression and preview commands name, wherever they are: a changed
 * compressor, renderer or script (`node ../tools/render.mjs`) changes the request digest, so it
 * is a new run, not a reused one. Each command's program is hashed only when it is named as a
 * relative path (`./compress.sh`, `../tools/render`); a program found on the PATH or named by an
 * absolute path is the interpreter or a system tool (node itself), and is not hashed. Arguments
 * that name no regular file (flags, words) are not inputs.
 */
function commandReads(
  config: ReturnType<typeof resolveMaterialProfile>,
  profileDir: string,
): Record<string, string> {
  const reads: Record<string, string> = {};
  for (const command of [config.compression?.command ?? [], config.preview?.command ?? []]) {
    command.forEach((arg, position) => {
      if (arg === "" || arg.includes("{{")) return;
      if (position === 0 && (isAbsolute(arg) || !/[\\/]/.test(arg))) return;
      const path = resolve(profileDir, arg);
      if (isFile(path)) reads[readName(profileDir, path)] = path;
    });
  }
  return reads;
}

/**
 * The source images the derivation names (`maps[channel].path`, `lightSources[].mask`), resolved
 * from its directory as the pipeline reads them: an edited source changes the request digest.
 */
function derivationReads(derivation: MaterialDerivation, baseDir: string): Record<string, string> {
  const reads: Record<string, string> = {};
  for (const [channel, input] of Object.entries(derivation.maps ?? {})) {
    if (typeof input?.path !== "string" || input.path === "") continue;
    const path = resolve(baseDir, input.path);
    if (isFile(path)) reads[`derivation/maps/${channel}`] = path;
  }
  (derivation.lightSources ?? []).forEach((source, index) => {
    if (typeof source?.mask !== "string" || source.mask === "") return;
    const path = resolve(baseDir, source.mask);
    if (isFile(path)) reads[`derivation/lightSources/${index}`] = path;
  });
  return reads;
}

/** The plan step: the inputs, the channels' model calls and the QA call, with no call made. */
async function prepare(args: MaterialsArgs, ctx: RunContext) {
  const spec = await readJson<AssetSpec>(args.spec);
  checkLikeness(spec.value, !isStripKind(spec.value.kind, ctx.extensions ?? CORE_REGISTRY));
  const profile = await loadProfile(args.profile);
  const derivation = await readJson<MaterialDerivation>(args.derivation);
  const provider = await providerSet(args.providerScript, ctx);
  const routes = provider.routes;
  const config = resolveMaterialProfile(profile.value.style?.materials);
  const { capUsd, capSource } = runCapParts(args.cap, ctx.settings);
  new Budget(capUsd);
  const needed = new Set(config.channels);
  if (needed.has("normal") && derivation.value.maps?.normal?.method === "height-derived-normal")
    needed.add("height");
  const operations = [...needed].flatMap((channel) => {
    const input = derivation.value.maps?.[channel];
    if (!input?.version?.trim())
      throw new InputError(`missing declared method/version for ${channel}`);
    return input.method === "model-assisted-painting" ? [`material-${channel}`] : [];
  });
  // At most one map-flicker decision per channel and frame pair the pixel comparison cannot clear.
  const frameCount = spec.value.frames?.count ?? 1;
  const flickerPairs = frameCount > 1 ? frameCount : 0;
  for (let i = 0; i < config.channels.length * flickerPairs; i++) operations.push("map-flicker");
  operations.push("material-qa");
  const perCall = operations.map((operation) => {
    const route = routes[operation];
    if (!route || !Number.isFinite(route.estimatedCostUsd) || route.estimatedCostUsd < 0)
      throw new InputError(`missing or invalid route for ${operation}`);
    return { operation, model: route.model, estimatedCostUsd: route.estimatedCostUsd };
  });
  const jobs = jobsOf(perCall, routes);
  const commands = commandReads(config, profile.dir);
  const work = await buildWorkPlan(materialsCommand, args, {
    promptAllow: ctx.settings.promptPolicy.allow,
    inputs: ["albedo", "spec", "profile", "derivation"],
    reads: {
      ...commands,
      ...derivationReads(derivation.value, derivation.dir),
    },
    jobs,
    capUsd,
    capSource,
    paid: paidBy(provider, jobs),
    providers: provider,
    candidates: 1,
  });
  const declared = declarationOption(args.digitalSourceType);
  return {
    inputFiles: [
      args.spec,
      args.profile,
      args.derivation,
      ...Object.values(commands),
      ...(args.providerScript ? [args.providerScript] : []),
    ],
    spec,
    profile,
    derivation,
    provider,
    routes,
    config,
    capUsd,
    perCall,
    work,
    declared,
  };
}

export const materialsCommand = defineCommand<MaterialsArgs>({
  name: "materials",
  tool: "materials",
  summary: "derive and check material maps, native renditions and target lit previews",
  details: `Derives the channels requested by style.materials, checks alignment and temporal stability
(a map-flicker decision on each frame pair whose map pixels cannot clear it),
writes native-resolution renditions, runs target compression and dusk-rain/night previews,
and judges the flat and lit images with vision QA. Rejected materials exit 5 and remain
unapproved. Model calls reserve against --cap. See docs/materials.md.`,
  input: {
    type: "object",
    properties: {
      albedo: {
        type: "string",
        description: "the painted albedo image",
        placeholder: "<painted.png>",
      },
      spec: { type: "string", description: "the asset spec", placeholder: "<spec.json>" },
      profile: { type: "string", description: "the target profile", placeholder: "<profile.json>" },
      derivation: {
        type: "string",
        description: "the declared method and version of every channel",
        placeholder: "<derivation.json>",
      },
      out: {
        type: "string",
        description: "where maps, renditions and the report are written",
        placeholder: "<directory>",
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
      digitalSourceType: {
        type: "string",
        description: "the IPTC digital source type to declare",
        placeholder: "<IPTC code or URI>",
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
    required: ["albedo", "spec", "profile", "derivation", "out"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "conditional", writes: "out" },
  confirm: "spend",
  plan: async (args, ctx) => (await prepare(args, ctx)).work,
  async run(args, ctx) {
    const {
      inputFiles,
      spec,
      profile,
      derivation,
      provider,
      routes,
      config,
      capUsd,
      perCall,
      work,
      declared,
    } = await prepare(args, ctx);
    const ledger = spendLedger(ctx, args.workItem);
    if (args.dryRun) {
      const planned = withPolicyCalls(work, perCall);
      const plan = {
        kind: "materials",
        channels: config.channels,
        scales: config.scales,
        calls: planned.length,
        perCall: planned,
      };
      const human = [
        `dry run: materials, ${plan.calls} planned call(s), nothing spent`,
        ...formatCalls(work, planned),
      ].join("\n");
      return dryRunOutcome(work, human, ledger, plan);
    }
    const call = new Caller({
      provider,
      budget: new Budget(capUsd, ledgerFor(ledger, provider, profile.value)),
      routes,
    });
    const result = await runMaterials({
      albedoPath: resolve(args.albedo),
      inputFiles,
      ...(declared && { digitalSourceType: declared }),
      spec: spec.value,
      profile: profile.value,
      derivation: derivation.value,
      baseDir: derivation.dir,
      profileDir: profile.dir,
      outDir: resolve(args.out),
      call,
      gate: gateOf(ctx),
    });
    const fields = { ...result };
    const human = `materials ${result.passed ? "passed QA" : "failed QA"}: ${result.reportPath}`;
    if (!result.passed)
      return refusal("qa_found_nothing", "material maps failed QA", fields, human);
    return { exitCode: 0, fields, human };
  },
});
