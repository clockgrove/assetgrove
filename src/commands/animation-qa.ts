import { recordLocation } from "../library/picked.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { planAcrossDirections, runAcrossDirections } from "../animation/across.ts";
import type { AcrossReport, DirectionStrip } from "../animation/across.ts";
import { familyReads, libraryFamilies, readSourceStrip } from "../animation/fill.ts";
import { measureThreshold, splitStrip } from "../animation/strip.ts";
import { thresholdsFor } from "../animation/templates.ts";
import { loadBible } from "../bible.ts";
import { Budget } from "../budget.ts";
import { Caller } from "../calls.ts";
import { decodeImage } from "../image/raster.ts";
import { loadIdentity } from "../identity.ts";
import { libraryConfig } from "../library/write.ts";
import { ledgerFor } from "../spend.ts";
import {
  importTargets,
  parseAnchor,
  planAnimationQa,
  runAnimationQa,
  directStripTarget,
  stripTarget,
  TEMPLATE_LOG,
} from "../animation/commands.ts";
import type { StripTarget } from "../animation/commands.ts";
import { FLICKER_LOG, formatReport, profileFrame } from "../animation/run.ts";
import { checkCommandSpec } from "../kind-schemas.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import { InputError } from "../errors.ts";
import { specForQa, loadProfile } from "../inputs.ts";
import { runCapParts } from "../budget.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { dryRunOutcome, refusal, formatWork, withPolicyCalls } from "./result.ts";
import { defineCommand } from "./types.ts";
import { MOTION_TEMPLATE_OPERATION } from "../routes.ts";
import type { Route } from "../routes.ts";
import type { RunContext } from "./types.ts";
import {
  DRY_RUN_PROPERTY,
  ROUND_PROPERTY,
  RUNS_PROPERTY,
  buildWorkPlan,
  promptsForJobs,
  bibleReads,
  jobOf,
  paidBy,
  routesOf,
} from "../runs/plan.ts";
import type { PlanJob } from "../runs/plan.ts";
import type { ImageSend } from "../local-use.ts";

interface AnimationQaArgs {
  strip?: string;
  family?: string;
  profile?: string;
  import?: string;
  out?: string;
  subject?: string;
  spec?: string;
  anchor?: string;
  noVision?: boolean;
  cap?: number;
  workItem?: string;
  providerScript?: string;
  dryRun?: boolean;
  round?: number;
  runs?: string;
  target?: string;
  action?: string;
  bible?: string;
}

/** The action's directions in the library: one strip target each, and the strips' frames. */
async function actionTargets(args: AnimationQaArgs, subject: string | undefined) {
  const conflict = (["strip", "import", "family"] as const).filter((n) => args[n] !== undefined);
  if (conflict.length > 0)
    throw new InputError(`--action checks a library action: do not give --${conflict[0]}`);
  const missing = [
    ...(args.target ? [] : ["--target"]),
    ...(subject ? [] : ["--subject"]),
    ...(args.profile ? [] : ["--profile"]),
  ];
  if (missing.length > 0) throw new InputError(`missing required option ${missing.join(", ")}`);
  const action = args.action as string;
  const profile = (await loadProfile(args.profile as string)).value;
  const anchor = parseAnchor(args.anchor);
  const root = libraryConfig(profile, resolve(args.target as string)).root;
  const found = libraryFamilies(root, subject as string, action);
  // One family per facing, the first by asset id; the others are named in the report, not dropped
  // without a word.
  const families = found.filter((f, i) => found.findIndex((g) => g.facing === f.facing) === i);
  const skipped = found
    .filter((f) => !families.includes(f))
    .map((f) => ({
      facing: f.facing,
      assetId: f.assetId,
      strip: f.strip,
      reason: `a second ${f.facing} family; ${families.find((g) => g.facing === f.facing)?.assetId} is checked`,
    }));
  if (families.length < 1)
    throw new InputError(`no facing of ${subject} ${action} in the library under ${root}`);
  const targets: StripTarget[] = [];
  const directions: DirectionStrip[] = [];
  for (const f of families) {
    const read = await readSourceStrip(f, profileFrame(profile));
    const family = `${action}-${f.facing}`;
    const t = stripTarget({
      path: f.strip,
      family,
      profile,
      subject: subject as string,
      saved: read,
      ...(anchor && { anchor }),
    });
    targets.push(t);
    directions.push({
      facing: f.facing,
      family,
      assetId: f.assetId,
      frames: splitStrip(decodeImage(read.bytes), read.frame),
      frame: read.frame,
      anchor: t.anchor,
      ...(read.local && { local: read.local }),
    });
  }
  return { targets, directions, profile, found, skipped };
}

async function lockOf(bible: string, subject: string) {
  const doc = await loadBible(bible);
  const lock = await loadIdentity(doc, subject);
  if (!lock) throw new InputError(`"${subject}" has no identity lock in ${doc.path}`);
  return lock;
}

/** The plan step: the strips, their flicker and holes calls and the WorkPlan, with no call made. */
async function prepare(args: AnimationQaArgs, ctx: RunContext) {
  const { capUsd, capSource } = runCapParts(args.cap, ctx.settings);
  const providers = await providerSet(args.providerScript, ctx);
  const routes = providers.routes;
  const vision = !args.noVision;
  const spec = await specForQa(args.spec);
  let targets: StripTarget[];
  let across: Omit<Awaited<ReturnType<typeof actionTargets>>, "targets"> | undefined;
  const subject = args.subject ?? spec.subject;
  if (args.action !== undefined) {
    const found = await actionTargets(args, subject);
    targets = found.targets;
    const { targets: _, ...rest } = found;
    across = rest;
  } else if (typeof args.import === "string") {
    if (args.strip !== undefined) throw new InputError("give --strip or --import, not both");
    targets = await importTargets(args.import);
  } else {
    const missing = (["strip", "family", "profile"] as const).filter((n) => !args[n]);
    if (missing.length > 0) {
      throw new InputError(`missing required option ${missing.map((n) => `--${n}`).join(", ")}`);
    }
    const profile = await loadProfile(args.profile as string);
    const anchor = parseAnchor(args.anchor);
    targets = [
      await directStripTarget({
        path: args.strip as string,
        family: args.family as string,
        profile: profile.value,
        ...(args.subject !== undefined && { subject: args.subject }),
        ...(anchor !== undefined && { anchor }),
      }),
    ];
  }
  if (spec.raw && targets[0])
    checkCommandSpec(spec.raw, targets[0].profile, ctx.extensions ?? CORE_REGISTRY);
  for (const t of targets) {
    if (subject !== undefined) t.subject = subject;
    if (spec.gait !== undefined) t.gait = spec.gait;
    // A named spec may use the confirmed name or the name requested before grouping.
    if (
      spec.template !== undefined &&
      (across !== undefined ||
        (spec.family === undefined
          ? targets.length === 1
          : t.family === spec.family || t.originalFamily === spec.family))
    )
      t.template = spec.template;
  }
  // --no-vision makes no call at all: a family whose template needs a decision stays undecided,
  // its template checks pending.
  const plan = await planAnimationQa(targets, routes, capUsd, vision, vision);
  const lock =
    across !== undefined && args.bible !== undefined
      ? await lockOf(args.bible, subject as string)
      : undefined;
  const acrossPlan = across
    ? planAcrossDirections(
        across.directions.map((d) => d.facing),
        routes,
        { vision, identity: vision && lock !== undefined },
      )
    : undefined;
  const flickers =
    plan.perFamily.reduce((sum, f) => sum + f.flickerCalls, 0) + (acrossPlan?.flickerCalls ?? 0);
  const holes = plan.perFamily.reduce((sum, f) => sum + f.holeCalls, 0);
  const decisions = plan.perFamily.reduce((sum, f) => sum + f.templateCalls, 0);
  const jobs: PlanJob[] = [];
  if (decisions > 0)
    jobs.push(
      jobOf(MOTION_TEMPLATE_OPERATION, routes[MOTION_TEMPLATE_OPERATION] as Route, decisions),
    );
  if (flickers > 0) jobs.push(jobOf("flicker", routes.flicker, flickers));
  if (holes > 0) jobs.push(jobOf("holes", routes.holes, holes));
  if (acrossPlan && acrossPlan.identityCalls > 0)
    jobs.push(jobOf("identity", routes.identity, acrossPlan.identityCalls));
  // Only the identity calls send the lock's references; with no call, nothing is sent.
  const identityRoutes = routesOf(jobs.filter((j) => j.operation === "identity"));
  const sends: ImageSend[] = [
    // Each strip whose frames a call shows, to the routes that would get them.
    ...targets.flatMap((t, i) => {
      const { flickerCalls, holeCalls } = plan.perFamily[i]!;
      const routes = routesOf(
        jobs.filter(
          (j) =>
            (j.operation === "flicker" && flickerCalls + (acrossPlan?.flickerCalls ?? 0) > 0) ||
            (j.operation === "holes" && holeCalls > 0) ||
            (j.operation === "identity" && across !== undefined),
        ),
      );
      return routes.length === 0 ? [] : [{ path: t.path, routes }];
    }),
    ...(identityRoutes.length > 0 && args.bible !== undefined
      ? Object.values(await bibleReads("bible", args.bible, [subject as string])).map((path) => ({
          path,
          routes: identityRoutes,
        }))
      : []),
  ];
  // Each library strip the run reads, its card and provenance, so a changed set is a new run.
  const acrossReads: Record<string, string> = across
    ? {
        ...familyReads(across.found),
        ...(args.bible !== undefined &&
          (await bibleReads("bible", args.bible, [subject as string]))),
      }
    : {};
  const work = await buildWorkPlan(animationQaCommand, args, {
    // All families of an import share the snapshot read from its one import record.
    ...(args.import !== undefined &&
      args.action === undefined && { spendProfile: () => targets[0]!.profile }),
    promptAllow: ctx.settings.promptPolicy.allow,
    inputs: ["spec", "strip", "profile", "import", "bible"],
    sends,
    ...(args.strip && {
      reads: {
        provenance: recordLocation(args.strip).path,
        ...(targets[0]?.timingPath && { timing: targets[0].timingPath }),
        ...(targets[0]?.cardPath && { card: targets[0].cardPath }),
      },
    }),
    ...(across && { reads: acrossReads }),
    ...promptsForJobs(jobs, [...new Set(targets.flatMap((t) => [t.family, t.subject]))]),
    jobs,
    capUsd,
    capSource,
    paid: paidBy(providers, jobs),
    providers,
    candidates: 0,
  });
  return {
    capUsd,
    providers,
    routes,
    vision,
    targets,
    plan,
    work,
    across,
    acrossPlan,
    lock,
    acrossReads,
    subjectName: subject,
  };
}

export const animationQaCommand = defineCommand<AnimationQaArgs>({
  name: "animation-qa",
  tool: "animation_qa",
  summary: "check strips against motion templates and for loop and continuity; write previews",
  details: `Checks each strip against its family's motion template (beats, timing, contact frames,
silhouette variation) and runs loop and continuity QA on pixels (loop seam, ground line,
footprint drift, a colour halo at the edge). Two checks need vision, within the
cost cap in USD: identity flicker, one call per pair of consecutive frames, each label and
confidence appended to flicker.jsonl; and holes, one call per frame with a see-through area
inside the figure's outline, which the model judges a hole or a natural opening between
parts. --no-vision skips both. Writes <family>.qa.json, the onion-skin
sheet <family>.onion.png and the looping preview <family>.webp into --out.
--import checks every family write-families wrote from that import.
--spec reads the asset spec's gait, template (and its subject, unless --subject is given); the
gait picks the motion template's footprint rule for it, over the profile's animation.gait.
A family no spec or grouping declares a template for, and that no template is named for, costs
one motion-template decision per run, logged to motion-template.jsonl. --no-vision makes no call
and needs no key: such a family stays undecided, its ground-contact, footprint-drift and
loop-seam checks pending ("not run: template undecided"), and the run exits 5 naming them.
With none chosen, ground contact, footprint drift and the loop seam are not applicable.
--import decides and checks a family write-families left undecided (its checks pending there).
--dry-run prints the planned calls, the cost forecast and the spend left under the daily and
work-item limits, writes nothing and needs no key.
Give --strip, --family and --profile for one strip, or --import for every family of an import.
--action checks every direction of a library action (--target, --subject or a spec's, --profile):
each strip as above, then consistency across the directions: frame size, figure height, ground
line and footprint centre on pixels and, with vision, identity flicker between neighbouring
directions and, with --bible, identity against the subject's lock (both advisory until measured
stable). Writes <subject>-<action>.directions.json into --out; a failed deterministic check
exits 5 naming the directions.
Exits 5 when any check fails; every failed check names its frame.`,
  input: {
    type: "object",
    properties: {
      strip: {
        type: "string",
        description: "the sprite strip to check",
        placeholder: "<strip.png>",
      },
      family: {
        type: "string",
        description: "the animation family of the strip",
        placeholder: "<name>",
      },
      profile: { type: "string", description: "the target profile", placeholder: "<profile.json>" },
      import: {
        type: "string",
        description: "check every family write-families wrote from this import",
        placeholder: "<import directory>",
      },
      out: {
        type: "string",
        description: "where reports and previews are written",
        default: ".assetgrove/animation",
      },
      subject: {
        type: "string",
        description: "the subject the strips show",
        placeholder: "<name>",
      },
      spec: {
        type: "string",
        description: "the asset spec; supplies the gait, template and subject",
        placeholder: "<spec.json>",
      },
      target: {
        type: "string",
        description: "the library's target directory, for --action",
        placeholder: "<dir>",
      },
      action: {
        type: "string",
        description: "check every direction of this action of --subject in the library",
        placeholder: "<action>",
      },
      bible: {
        type: "string",
        description:
          "with --action, the bible whose identity lock the directions are checked against",
        placeholder: "<bible.md>",
      },
      anchor: { type: "string", description: "the anchor point of the frames", placeholder: "x,y" },
      noVision: {
        type: "boolean",
        description: "skip the flicker and holes checks that need vision",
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
      round: ROUND_PROPERTY,
      runs: RUNS_PROPERTY,
      dryRun: DRY_RUN_PROPERTY,
    },
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "conditional", writes: "out" },
  confirm: "spend",
  plan: async (args, ctx) => (await prepare(args, ctx)).work,
  async run(args, ctx) {
    const {
      capUsd,
      providers,
      routes,
      vision,
      targets,
      plan,
      work,
      across,
      acrossPlan,
      lock,
      acrossReads,
      subjectName,
    } = await prepare(args, ctx);
    const acrossUsd = acrossPlan?.estimatedCostUsd ?? 0;
    if (args.dryRun) {
      const human = [
        formatWork(`${targets.length} strip(s)`, work),
        ...plan.perFamily.map(
          (f) =>
            `  ${f.family}: ${f.flickerCalls} flicker call(s)  ${plan.model}; ${f.holeCalls} holes call(s)  ${plan.holesModel}` +
            (f.templateCalls > 0
              ? `; ${f.templateCalls} motion-template call  ${plan.templateModel}`
              : ""),
        ),
        ...(acrossPlan
          ? [
              `  across directions: ${acrossPlan.flickerCalls} flicker call(s); ${acrossPlan.identityCalls} identity call(s)`,
            ]
          : []),
      ].join("\n");
      const ledger = spendLedger(ctx, args.workItem);
      return dryRunOutcome(work, human, ledger, {
        ...plan,
        calls: work.jobs.reduce((n, j) => n + j.count, 0),
        perRequest: withPolicyCalls(work, []),
        ...(acrossPlan && { across: acrossPlan }),
      } as unknown as Record<string, unknown>);
    }
    const outDir = resolve(args.out ?? ".assetgrove/animation");
    const provider = { provider: providers, name: providers.billing.providerId };
    const acrossLedger = across
      ? ledgerFor(spendLedger(ctx, args.workItem), providers)?.forProfile(across.profile)
      : undefined;
    // The per-strip run checks only its own forecast: the whole forecast must fit before any call.
    const sumBudget = new Budget(capUsd, acrossLedger);
    const priorUsd = sumBudget.spentUsd;
    if (acrossPlan)
      sumBudget.check(
        plan.estimateUsd + acrossUsd,
        "the per-strip calls and the calls across directions",
      );
    const directionsReport = across
      ? join(outDir, `${subjectName}-${args.action}.directions.json`)
      : undefined;
    const qa = await runAnimationQa({
      inputFiles: [
        args.spec,
        args.profile,
        args.import,
        args.bible,
        args.providerScript,
        ...Object.values(acrossReads),
      ].filter((x) => x !== undefined),
      ...(directionsReport && { directionsReport }),
      targets,
      outDir,
      routes,
      capUsd,
      ledger: spendLedger(ctx, args.workItem),
      provider,
      vision,
      decide: vision,
    });
    const { results, templateDecisions } = qa;
    let spentUsd = qa.spentUsd;
    let directions: AcrossReport | undefined;
    if (across && directionsReport) {
      const subject = subjectName as string;
      const budget = new Budget(Math.max(0, capUsd - (qa.spentUsd - priorUsd)), acrossLedger);
      const first = targets[0] as StripTarget;
      directions = await runAcrossDirections({
        subject,
        action: args.action as string,
        directions: across.directions,
        thresholds: thresholdsFor(across.profile),
        threshold: measureThreshold(first.style),
        ...(vision && {
          call: new Caller({
            provider: providers,
            providerName: provider.name,
            budget,
            routes,
          }),
        }),
        ...(vision && lock !== undefined && { identity: lock }),
        routes,
      });
      spentUsd += budget.spentUsd - priorUsd;
      await mkdir(outDir, { recursive: true });
      if (across.skipped.length > 0) directions = { ...directions, skipped: across.skipped };
      await writeFile(directionsReport, `${JSON.stringify(directions, null, 2)}\n`);
    }
    const lines: string[] = [];
    for (const r of results) {
      lines.push(...formatReport(r.report));
      lines.push(`  onion skin ${r.files.onion}`, `  preview ${r.files.preview}`);
    }
    // Each log is named only when this run wrote to it.
    const logs = [
      ...(vision ? [join(outDir, FLICKER_LOG)] : []),
      ...(templateDecisions.length > 0 ? [join(outDir, TEMPLATE_LOG)] : []),
    ];
    if (vision || spentUsd > 0)
      lines.push(
        `$${spentUsd.toFixed(4)} spent` +
          (logs.length > 0 ? `; decisions in ${logs.join(" and ")}` : ""),
      );
    const acrossFailed = (directions?.reasons ?? []).filter((r) => !r.passed && !r.shadow);
    if (directions) {
      for (const r of directions.reasons)
        if (!r.passed) lines.push(`  ${r.check}: ${r.reason}${r.shadow ? " (advisory)" : ""}`);
      for (const s of directions.skipped ?? [])
        lines.push(`  not checked: ${s.assetId} (${s.strip}), ${s.reason}`);
      lines.push(
        `directions ${directions.directions.map((d) => d.facing).join(", ")}: ${directions.passed ? "passed" : "failed"}`,
      );
    }
    const fields = {
      outDir,
      spentUsd,
      templateDecisions,
      families: results.map((r) => ({
        ...r.report,
        decisions: r.decisions,
        holeDecisions: r.holeDecisions,
        files: r.files,
      })),
      ...(directions && { directions, directionsReport }),
    };
    const human = lines.join("\n");
    const failed = results
      .filter((r) => r.report.reasons.some((x) => !x.passed && !x.shadow))
      .map((r) => r.report.family);
    const pending = results
      .filter((r) => !r.report.passed && !failed.includes(r.report.family))
      .map((r) => r.report.family);
    if (failed.length > 0 || pending.length > 0 || acrossFailed.length > 0) {
      const message = [
        ...(failed.length > 0 ? [`animation QA failed for ${failed.join(", ")}`] : []),
        ...(acrossFailed.length > 0
          ? [
              `consistency across directions failed: ${[...new Set(acrossFailed.map((r) => r.check))].join(", ")}`,
            ]
          : []),
        ...(pending.length > 0
          ? [
              `checks pending for ${pending.join(", ")} (template undecided: run without ` +
                "--no-vision to decide it, or declare template)",
            ]
          : []),
      ].join("; ");
      return refusal("qa_found_nothing", message, fields, human);
    }
    return { exitCode: 0, fields, human };
  },
});
