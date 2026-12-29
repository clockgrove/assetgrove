import { resolveStyle } from "../style.ts";
import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { facingRequirement } from "../animation/facing.ts";
import type { Facing } from "../animation/facing.ts";
import {
  fillPlan,
  libraryFamilies,
  mirrorImport,
  readMirrorSource,
  readSourceStrip,
  familyReads,
  renderedImport,
} from "../animation/fill.ts";
import type { FillStep, MirrorSourceStrip } from "../animation/fill.ts";
import {
  handednessVerdict,
  judgeHandedness,
  mirrorHandedness,
  sidedLock,
} from "../animation/handedness.ts";
import { templatesFor } from "../animation/templates.ts";
import { knownTemplate } from "../animation/template-choice.ts";
import { Budget, runCapParts } from "../budget.ts";
import { Caller, collectCalls } from "../calls.ts";
import { runConcurrently } from "../concurrent.ts";
import { InputError } from "../errors.ts";
import type { Raster } from "../image/raster.ts";
import { createRaster, decodePng, encodeModelPng, getPixel, setPixel } from "../image/raster.ts";
import {
  declarationOption,
  lockFor,
  loadProfile,
  loadStyleBible,
  readBytes,
  readJson,
} from "../inputs.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import { readDigitalSourceType, sourceDeclaration, DIGITAL_SOURCE_TYPES } from "../metadata.ts";
import type { DigitalSourceType } from "../metadata.ts";
import { declarer } from "../machine-identity.ts";
import { assertGlbPath } from "../model3d/glb.ts";
import { parseSpriteGlb } from "../sprite/render.ts";
import { clips } from "../model3d/scene.ts";
import { libraryConfig, libraryFile } from "../library/write.ts";
import {
  chooseStyleReferences,
  sentReferenceHashes,
  subjectReferencePaths,
  routesFor,
  stillSends,
} from "../style-references.ts";
import type { ImageSend } from "../local-use.ts";
import { checkSpecValues } from "../paths.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { mergeFiltering } from "../qa/stability.ts";
import type { FilteringState } from "../qa/stability.ts";
import { ledgerFor } from "../spend.ts";
import {
  bibleInputPaths,
  checkLikeness,
  sharedTexts,
  sha256,
  frameGrid,
  subjectOf,
  withSharedText,
  partReference,
} from "../request.ts";
import {
  HANDEDNESS_OPERATION,
  IDENTITY_CAST_OPERATION,
  IDENTITY_CHECK_OPERATION,
} from "../routes.ts";
import type { Route } from "../routes.ts";
import {
  facingLines,
  generateSheet,
  motionLines,
  planSheet,
  writeSheetContact,
} from "../sheet/generate.ts";
import { groupingSends } from "../sheet/group.ts";
import { GROUPING_FILE, familyHandoffStandIn } from "../sheet/import.ts";
import { SliceError } from "../sheet/slice.ts";
import type { ImportRecord } from "../sheet/import.ts";
import type { Grouping } from "../sheet/types.ts";
import type { AssetSpec, CallRecord, LoadedReference, Reason, TargetProfile } from "../types.ts";
import {
  DRY_RUN_PROPERTY,
  ROUND_PROPERTY,
  RUNS_PROPERTY,
  bibleReads,
  buildWorkPlan,
  promptsForJobs,
  jobsOf,
  paidBy,
  specReads,
  styleBibleReads,
} from "../runs/plan.ts";
import {
  dryRunOutcome,
  formatStyleReferences,
  refusal,
  withPolicyCalls,
  formatCalls,
} from "./result.ts";
import { defineCommand } from "./types.ts";
import type { RunContext } from "./types.ts";

interface FillFacingsArgs {
  target: string;
  spec: string;
  bible: string;
  profile: string;
  cap?: number;
  imports?: string;
  lockBible?: string;
  identityMode?: string;
  maxHalo?: number;
  workItem?: string;
  providerScript?: string;
  digitalSourceType?: string;
  dryRun?: boolean;
  round?: number;
  runs?: string;
}

/**
 * The rigged model the spec renders generated facings from, read once, with the clip and the
 * digital source type its imports carry; undefined when the spec names no model or nothing is generated.
 */
async function modelOf(
  args: FillFacingsArgs,
  ctx: RunContext,
  spec: { value: AssetSpec; dir: string },
  profile: TargetProfile,
  action: string,
  generates: boolean,
) {
  const model = spec.value.model;
  if (model === undefined || !generates) return undefined;
  if (!profile.camera)
    throw new InputError(
      `target profile ${args.profile} declares no camera; fill-facings renders from ${model} at the profile's camera`,
    );
  const path = resolve(spec.dir, model);
  assertGlbPath(path);
  const bytes = await readBytes(path, "model");
  // write-families records the model as each family's editable source, which must be in the library.
  libraryFile(profile, resolve(args.target), path);
  const clip = spec.value.animationFamily ?? action;
  const all = clips(parseSpriteGlb(bytes));
  if (!all.some((c) => c.name === clip))
    throw new InputError(
      `${path} has no clip named "${clip}"; its clips are ${all.map((c) => `"${c.name}"`).join(", ") || "none"}`,
    );
  const declared = declarationOption(args.digitalSourceType);
  const digitalSourceType: DigitalSourceType | undefined = declared
    ? sourceDeclaration(declared, declarer()).value
    : readDigitalSourceType(bytes, "model/gltf-binary");
  if (digitalSourceType === undefined || digitalSourceType === DIGITAL_SOURCE_TYPES.undeclared)
    throw new InputError(
      `${path} declares no digital source type, so its rendered facings would have none; pass --digital-source-type`,
    );
  return { path, bytes, clip, digitalSourceType, traits: ctx.extensions ?? CORE_REGISTRY };
}

/** The plan step: the steps, one sheet's calls per generated facing, and the WorkPlan, with no call. */
async function prepare(args: FillFacingsArgs, ctx: RunContext) {
  const { capUsd, capSource } = runCapParts(args.cap, ctx.settings);
  if (args.maxHalo !== undefined && !(args.maxHalo >= 0 && args.maxHalo <= 1))
    throw new InputError(
      `the matte limit --max-halo must be a fraction from 0 to 1, not ${args.maxHalo}`,
    );
  const spec = await readJson<AssetSpec>(args.spec);
  checkLikeness(spec.value, false);
  const action = spec.value.action;
  if (typeof action !== "string" || action === "")
    throw new InputError("the spec must name the action whose facings are filled");
  const subject = spec.value.subject ?? spec.value.assetId;
  const bible = await loadStyleBible(args.bible);
  const lockBible = args.lockBible ?? args.bible;
  const profile = await loadProfile(args.profile);
  const requirement = facingRequirement(profile.value);
  if (!requirement) throw new InputError("the profile sets no animation.facings");
  const existing = libraryFamilies(
    libraryConfig(profile.value, resolve(args.target)).root,
    subject,
    action,
  );
  const steps = fillPlan({
    subject,
    action,
    requirement,
    existing,
    ...(spec.value.generateFacings && {
      generate: spec.value.generateFacings as Facing[],
    }),
  });
  const directionSpecs = steps.flatMap((s) => {
    if (s.how !== "generate") return [];
    const { generateFacings: _, ...rest } = spec.value;
    return [
      {
        ...rest,
        assetId: subject,
        subject,
        action,
        facing: s.facing,
        animationFamily: `${action}-${s.facing}`,
      } satisfies AssetSpec,
    ];
  });
  for (const d of directionSpecs)
    checkSpecValues(profile.value, familyHandoffStandIn(d, profile.value));
  // Each library family a facing mirrors is read now, at its own frame size and count, so a
  // source the mirror cannot be made from refuses the request (and its dry run) before any spend.
  const grid = frameGrid(spec.value, profile.value, 1);
  const mirrorSources = new Map<Facing, MirrorSourceStrip>();
  for (const s of steps)
    if (s.how === "mirror" && s.from.assetId !== undefined)
      mirrorSources.set(
        s.facing,
        await readMirrorSource(existing.find((f) => f.facing === s.from.facing)!, grid.frame),
      );
  const rendering = await modelOf(
    args,
    ctx,
    spec,
    profile.value,
    action,
    directionSpecs.length > 0,
  );
  const inputs =
    !rendering && directionSpecs[0] ? bibleInputPaths(directionSpecs[0], bible.value) : undefined;
  const providers = await providerSet(args.providerScript, ctx);
  const routes = providers.routes;
  const lock = await lockFor(lockBible, args.identityMode, subject, profile.value, routes);
  const identityCalls = lock
    ? [
        lock.settings.question === "cast" ? IDENTITY_CAST_OPERATION : "identity",
        ...(lock.settings.mode === "enforce" ? [IDENTITY_CHECK_OPERATION] : []),
      ].map((operation) => ({
        operation,
        model: (routes[operation] as Route).model,
        estimatedCostUsd: (routes[operation] as Route).estimatedCostUsd,
      }))
    : [];
  const sided = lockBible === undefined ? undefined : await sidedLock(lockBible, subject);
  const handednessRoute = routes[HANDEDNESS_OPERATION] as Route;
  const handednessCalls = sided
    ? directionSpecs.flatMap(() =>
        sided.features.map(() => ({
          operation: HANDEDNESS_OPERATION,
          model: handednessRoute.model,
          estimatedCostUsd: handednessRoute.estimatedCostUsd,
        })),
      )
    : [];
  const perCall = [
    ...(rendering
      ? []
      : directionSpecs.flatMap((d) => [...planSheet(d, profile.value, routes), ...identityCalls])),
    ...handednessCalls,
  ];
  const jobs = jobsOf(perCall, routes);
  const templates = templatesFor(profile.value);
  const family = directionSpecs[0]?.animationFamily;
  const known = family ? knownTemplate(family, templates, spec.value.template) : undefined;
  const motionTemplates = known ? [known.template] : templates;
  // Each generated facing is a new sheet image, so it takes the style references chosen once here.
  const subjectPaths = await subjectReferencePaths(spec, lockBible, bible);
  const choice = await chooseStyleReferences({
    bible: bible.value,
    bibleDir: bible.dir,
    spec: spec.value,
    operations: directionSpecs.length > 0 && !rendering ? ["sheet"] : [],
    routes: routes as unknown as Record<string, Route>,
    stateDir: ctx.settings.stateDir,
    own: await sentReferenceHashes(bible.value, subjectPaths),
  });
  const lockReads =
    lock && lockBible !== undefined
      ? await bibleReads("lockBible", lockBible, lock.cast ? undefined : [lock.record.subject])
      : {};
  // A cast's reads hold every image of the bible; its calls send only the locks'.
  const lockSends = !inputs
    ? {}
    : lock?.cast && lockBible !== undefined
      ? await bibleReads(
          "lockBible",
          lockBible,
          lock.cast.map((m) => m.record.subject),
        )
      : lockReads;
  // Every handedness call sends the lock's turnaround, whatever the identity mode.
  const sidedReads =
    sided && lockBible !== undefined && handednessCalls.length
      ? {
          [`lockBible/${sided.turnaround.path}`]: resolve(
            dirname(lockBible),
            sided.turnaround.path,
          ),
        }
      : {};
  const judged = routesFor(jobs, [
    IDENTITY_CAST_OPERATION,
    "identity",
    IDENTITY_CHECK_OPERATION,
    HANDEDNESS_OPERATION,
  ]);
  const sends: ImageSend[] = [
    ...(inputs
      ? [
          ...stillSends({ spec, bible, jobs, operations: ["sheet"], choice }),
          ...groupingSends(inputs.subject, bible.dir, jobs),
          // Each generated sheet is shown the first frame of the directions there are.
          ...existingDirections(existing).map((e) => ({
            path: e.strip,
            ...routesFor(jobs, ["sheet"]),
          })),
        ]
      : []),
    // A rendered direction is a picture of the model: the calls that judge it send its pixels.
    ...(rendering && judged.routes?.length ? [{ path: rendering.path, ...judged }] : []),
    ...Object.values(lockSends).map((path) => ({
      path,
      ...routesFor(jobs, [IDENTITY_CAST_OPERATION, "identity", IDENTITY_CHECK_OPERATION]),
    })),
    ...Object.values(sidedReads).map((path) => ({
      path,
      ...routesFor(jobs, [HANDEDNESS_OPERATION]),
    })),
  ];
  const work = await buildWorkPlan(fillFacingsCommand, args, {
    ...(choice.plan !== undefined && { styleReferences: choice.plan }),
    sends,
    promptAllow: ctx.settings.promptPolicy.allow,
    inputs: ["spec", "bible", "profile", "lockBible"],
    reads: {
      ...styleBibleReads("bible", bible),
      ...choice.reads,
      ...specReads("spec", spec),
      ...(rendering && { model: rendering.path }),
      ...familyReads(existing),
      ...lockReads,
      ...sidedReads,
      ...(lock?.recordPath !== undefined && {
        "lockBible/identity-thresholds": lock.recordPath,
      }),
    },
    ...promptsForJobs(jobs, [
      subjectOf(spec.value),
      ...motionTemplates.flatMap((t) => motionLines(t, undefined)),
      ...directionSpecs.flatMap(facingLines),
    ]),
    jobs,
    capUsd,
    capSource,
    paid: paidBy(providers, jobs),
    providers,
    candidates: rendering ? 0 : directionSpecs.length,
  });
  return {
    spec,
    bible,
    profile,
    providers,
    routes,
    capUsd,
    lock,
    sided,
    perCall,
    work,
    steps,
    existing,
    directionSpecs,
    subject,
    action,
    grid,
    mirrorSources,
    choice,
    rendering,
  };
}

/** The strips whose first frame a generated direction is shown: one per facing. */
function existingDirections<T extends { facing: string }>(existing: readonly T[]): T[] {
  return existing.filter((e, i) => existing.findIndex((x) => x.facing === e.facing) === i);
}

/** The first frame of a library strip, at the strip's own frame size, as an existing direction's reference. */
async function firstFrame(
  source: { assetId: string; strip: string; facing: string },
  fallbackFrame: { width: number; height: number },
): Promise<LoadedReference> {
  const { strip, facing } = source;
  const read = await readSourceStrip(source, fallbackFrame);
  const full = decodePng(read.bytes);
  const frame = createRaster(Math.min(read.frame.width, full.width), full.height);
  for (let y = 0; y < full.height; y++)
    for (let x = 0; x < frame.width; x++) setPixel(frame, x, y, getPixel(full, x, y));
  const bytes = encodeModelPng(frame);
  return partReference({ role: `existing direction ${facing}`, path: strip, bytes }, read);
}

/** The family a direction's own frames are in: the grouping's non-mirror one for `facing`. */
function ownFamily(grouping: Grouping, action: string, facing: string) {
  const own = grouping.families.filter((f) => f.mirrorOf === undefined);
  return (
    own.find((f) => f.name === `${action}-${facing}`) ??
    own.find((f) => f.facing === facing) ??
    own[0]
  );
}

/** A plan step as shown: `render` is a direction to generate that the spec's model renders. */
type ShownStep = FillStep | { facing: Facing; how: "render" };

const describe = (s: ShownStep): string =>
  s.how === "generate"
    ? `${s.facing}: generate`
    : s.how === "render"
      ? `${s.facing}: render from the model`
      : `${s.facing}: mirror ${s.from.facing}${s.from.assetId ? ` of ${s.from.assetId}` : " (generated in this request)"}`;

export const fillFacingsCommand = defineCommand<FillFacingsArgs>({
  name: "fill-facings",
  tool: "fill_facings",
  summary: "generate or mirror the facings a character lacks for an action, as imports to confirm",
  details: `Fills the facings the profile's animation.facings set lacks for the spec's action. A facing
whose opposite exists, or is generated in the request, is its horizontal mirror, an import that
spends nothing; the others are generated as sheets of one facing each, with the character's
existing directions as references. The spec's generateFacings (over the profile's) forces a
facing to be generated. Each import's grouping is proposed: review it, set its status to
confirmed and run write-families. When the spec names a rigged .glb (model, relative to the spec),
the generated facings are rendered from it at the profile camera turned to each facing, from the
clip named by animationFamily or else the action, at no cost. --dry-run prints the steps and the forecast and writes nothing.`,
  input: {
    type: "object",
    properties: {
      target: {
        type: "string",
        description: "the game directory whose library holds the character",
        placeholder: "<game-dir>",
      },
      spec: {
        type: "string",
        description: "the base sheet spec: the subject, the action and the frames",
        placeholder: "<spec.json>",
      },
      bible: {
        type: "string",
        description: "the style bible (BIBLE.md)",
        placeholder: "<BIBLE.md>",
      },
      profile: {
        type: "string",
        description: "the target profile",
        placeholder: "<profile.json>",
      },
      cap: {
        type: "number",
        description:
          "the run's cost cap in USD, shared by every generated facing; at most, and by default, the settings' caps.runUsd",
        placeholder: "<usd>",
      },
      imports: {
        type: "string",
        description: "where imports are staged",
        default: ".assetgrove/imports",
      },
      lockBible: {
        type: "string",
        description:
          "score each sheet against the subject's identity lock in this art bible (default: --bible)",
        placeholder: "<BIBLE.md>",
      },
      identityMode: {
        type: "string",
        description: "override the profile's identity mode",
        placeholder: "<off|shadow|enforce>",
      },
      maxHalo: {
        type: "number",
        minimum: 0,
        description:
          "the matte checks' limit, 0 to 1: the share of a frame's edge pixels that may keep the background colour (default 0.005)",
        placeholder: "<fraction>",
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
      digitalSourceType: {
        type: "string",
        description: "the IPTC digital source type to declare",
        placeholder: "<IPTC code or URI>",
      },
      runs: RUNS_PROPERTY,
      round: ROUND_PROPERTY,
      dryRun: DRY_RUN_PROPERTY,
    },
    required: ["target", "spec", "bible", "profile"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "conditional", writes: "runs" },
  confirm: "spend",
  plan: async (args, ctx) => (await prepare(args, ctx)).work,
  async run(args, ctx) {
    const ledger = spendLedger(ctx, args.workItem);
    const p = await prepare(args, ctx);
    const { profile, steps, capUsd, work, perCall } = p;
    // With a model, each direction to generate is rendered instead: the plan says so.
    const shown: ShownStep[] = steps.map((s) =>
      s.how === "generate" && p.rendering ? { facing: s.facing, how: "render" } : s,
    );
    if (args.dryRun) {
      const planned = withPolicyCalls(work, perCall);
      const plan = {
        kind: "fill-facings",
        sheets: p.rendering ? 0 : p.directionSpecs.length,
        ...(p.rendering && { renders: p.directionSpecs.length }),
        calls: planned.length,
        perCall: planned,
      };
      const human = [
        `dry run: ${steps.length} facing(s) to fill, ${p.rendering ? `${p.directionSpecs.length} rendered from the model` : `${p.directionSpecs.length} generated sheet(s)`}, nothing spent`,
        ...shown.map((s) => `  ${describe(s)}`),
        ...formatCalls(work, planned),
        ...formatStyleReferences(work),
      ].join("\n");
      const outcome = await dryRunOutcome(
        work,
        human,
        ledger,
        plan,
        p.rendering || !p.directionSpecs.length
          ? undefined
          : resolveStyle(profile.value.style, p.bible.value.palette).color,
      );
      return { ...outcome, fields: { ...outcome.fields, steps: shown } };
    }
    const importsDir = resolve(args.imports ?? ".assetgrove/imports");
    const { grid } = p;
    const directions: LoadedReference[] = [];
    for (const e of existingDirections(p.existing))
      directions.push(await firstFrame(e, grid.frame));
    const result: Record<
      string,
      { importDir?: string; grouping?: Grouping; record?: ImportRecord }
    > = {};
    const imports: Record<string, unknown>[] = [];
    const lines: string[] = [];
    let filtering: FilteringState[] = [];
    const frameOf = async (made: { importDir: string; record: ImportRecord }, id?: number) => {
      const frame = made.record.frames.find((f) => f.id === id);
      return frame
        ? decodePng(new Uint8Array(await readFile(join(made.importDir, frame.file))))
        : undefined;
    };
    // One Budget for every direction, so each reserves against the one cap. Its start counts what
    // was spent before the directions (the run's prompt-policy check and unanswered calls).
    const shared = new Budget(capUsd, ledgerFor(ledger, p.providers, profile.value));
    const start = shared.spentUsd;
    // The handedness check of one candidate frame; a failing reason that filters is the failure.
    // A direction the check could not judge (no frame, or the check's call failed) keeps its import
    // and says why in `handedness`, as `{ notJudged }`.
    const judge = async (
      facing: string,
      raster: Raster | undefined,
    ): Promise<{ handedness?: Reason[] | { notJudged: string }; failure?: string }> => {
      const { sided } = p;
      if (!sided) return {};
      const notJudged = (why: string) => {
        lines.push(`${facing}: handedness not judged: ${why}`);
        return { handedness: { notJudged: why } };
      };
      if (!raster) return notJudged("no frame of the direction was found");
      const call = new Caller({
        provider: p.providers,
        budget: shared,
        routes: p.routes,
        log: ctx.log,
      });
      try {
        const asked = await judgeHandedness(call, {
          subject: p.subject,
          facing,
          turnaround: sided.turnaround,
          candidate: raster,
          features: sided.features,
        });
        const verdict = handednessVerdict(asked, p.routes);
        filtering = mergeFiltering(filtering, verdict.filtering);
        for (const r of verdict.advisory)
          lines.push(`${facing}: handedness (advisory, not filtered): ${r}`);
        return {
          handedness: verdict.reasons,
          ...(verdict.failure && { failure: verdict.failure }),
        };
      } catch (error) {
        return notJudged((error as Error).message);
      }
    };
    // A mirror's handedness needs no model: with one-sided features in the lock, it swaps them.
    const judgeMirror = (
      facing: string,
      from: string,
    ): { handedness?: Reason[]; failure?: string } => {
      if (!p.sided) return {};
      const reasons = mirrorHandedness(facing, from, p.sided.features);
      return {
        handedness: reasons,
        failure: `handedness: ${reasons.map((r) => r.reason).join("; ")}`,
      };
    };
    const fail = (
      facing: string,
      how: string,
      message: string,
      spent?: number,
      handedness?: unknown,
    ) => {
      imports.push({
        facing,
        how,
        failed: message,
        ...(spent !== undefined && { spentUsd: spent }),
        // A direction its handedness failed keeps the reasons that name each feature.
        ...(handedness !== undefined && { handedness }),
      });
      lines.push(`${facing}: failed, ${message}`);
    };
    // The free mirrors of library families first: their sources were read in the plan step.
    for (const step of steps) {
      if (step.how !== "mirror" || step.from.assetId === undefined) continue;
      const { facing, from } = step;
      const judged = judgeMirror(facing, from.facing);
      if (judged.failure) {
        fail(facing, "mirror", judged.failure, undefined, judged.handedness);
        continue;
      }
      try {
        const made = await mirrorImport({
          strip: from.strip as string,
          read: p.mirrorSources.get(facing) as MirrorSourceStrip,
          source: { assetId: from.assetId as string, facing: from.facing },
          action: p.action,
          subject: p.subject,
          profile: profile.value,
          importsDir,
          ...(p.spec.value.template !== undefined && {
            template: p.spec.value.template,
          }),
          ...(p.spec.value.gait !== undefined && { gait: p.spec.value.gait }),
          ...(p.spec.value.anchor && { anchor: p.spec.value.anchor }),
          ...(p.spec.value.frames?.durationMs !== undefined && {
            durationMs: p.spec.value.frames.durationMs,
          }),
        });
        imports.push({
          facing,
          how: "mirror",
          importDir: made.importDir,
          ...(judged.handedness && { handedness: judged.handedness }),
        });
        lines.push(`${facing}: mirror of ${from.assetId}, import ${made.importDir}`);
      } catch (error) {
        if (!(error instanceof InputError || error instanceof SliceError)) throw error;
        fail(facing, "mirror", error.message);
      }
    }
    type Made = Awaited<ReturnType<typeof generateSheet>>;
    type Generated = { made?: Made; error?: unknown; records: CallRecord[] };
    // The generated directions' sheets run at once against the shared Budget; each task keeps its
    // own call records and never rejects, so a failed direction does not stop the others.
    const generated: Generated[] = p.rendering
      ? []
      : await runConcurrently(
          p.directionSpecs.map((dir) => async (): Promise<Generated> => {
            const records: CallRecord[] = [];
            try {
              const made = await collectCalls(records, () =>
                generateSheet({
                  spec: dir,
                  specDir: p.spec.dir,
                  bible: p.bible.value,
                  bibleDir: p.bible.dir,
                  profile: profile.value,
                  routes: p.routes,
                  provider: p.providers,
                  importsDir,
                  directions,
                  styleReferences: { operations: ["sheet"], references: p.choice.references },
                  ...(args.maxHalo !== undefined && {
                    matte: { maxHaloFraction: args.maxHalo },
                  }),
                  budget: shared,
                  log: ctx.log,
                  ledger,
                  ...(p.lock && {
                    identity: {
                      record: p.lock.record,
                      references: p.lock.references,
                      settings: p.lock.settings,
                      ...(p.lock.cast && { cast: p.lock.cast }),
                    },
                  }),
                }),
              );
              return { made, records };
            } catch (error) {
              return { error, records };
            }
          }),
        );
    for (const dir of p.directionSpecs) {
      const facing = dir.facing as string;
      if (p.rendering) {
        const { rendering } = p;
        try {
          const made = await renderedImport({
            spec: dir,
            facing: facing as Facing,
            clip: rendering.clip,
            modelBytes: rendering.bytes,
            modelPath: rendering.path,
            digitalSourceType: rendering.digitalSourceType,
            traits: rendering.traits,
            action: p.action,
            subject: p.subject,
            profile: profile.value,
            importsDir,
            ...(p.spec.value.template !== undefined && { template: p.spec.value.template }),
            ...(p.spec.value.gait !== undefined && { gait: p.spec.value.gait }),
          });
          const judged = await judge(
            facing,
            await frameOf(made, ownFamily(made.grouping, p.action, facing)?.frames?.[0]),
          );
          if (judged.failure) {
            fail(facing, "render", judged.failure, undefined, judged.handedness);
            continue;
          }
          result[facing] = {
            importDir: made.importDir,
            grouping: made.grouping,
            record: made.record,
          };
          imports.push({
            facing,
            how: "render",
            importDir: made.importDir,
            spentUsd: 0,
            ...(judged.handedness && { handedness: judged.handedness }),
          });
          lines.push(
            `${facing}: rendered from ${basename(rendering.path)} at yaw ${made.yawDeg}, import ${made.importDir}`,
          );
        } catch (error) {
          if (!(error instanceof InputError || error instanceof SliceError)) throw error;
          fail(facing, "render", error.message);
        }
        continue;
      }
      const { made, error, records } = generated[p.directionSpecs.indexOf(dir)] as Generated;
      // What this direction's own calls cost, a failed slice included.
      const sheetUsd = records.reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
      // Before any spend an error ends the request as it would generate-sheet; after it, the
      // paid directions are reported and the failed one is listed with what it spent.
      if (error !== undefined) {
        if (!(error instanceof SliceError) && shared.spentUsd === start) throw error;
        fail(facing, "generate", (error as Error).message, sheetUsd);
        continue;
      }
      // The run's contact row, written here in direction order rather than by each concurrent
      // sheet, so the last generated direction's row is the one left, as in a serial run.
      if (ctx.run) await writeSheetContact(ctx.run.dir, made!, dir, p.spec.dir);
      const judged = await judge(
        facing,
        await frameOf(made!, ownFamily(made!.grouping, p.action, facing)?.frames?.[0]),
      );
      if (judged.failure) {
        fail(facing, "generate", judged.failure, sheetUsd, judged.handedness);
        continue;
      }
      result[facing] = {
        importDir: made!.importDir,
        grouping: made!.grouping,
        record: made!.record,
      };
      imports.push({
        facing,
        how: "generate",
        importDir: made!.importDir,
        spentUsd: sheetUsd,
        ...(judged.handedness && { handedness: judged.handedness }),
      });
      lines.push(`${facing}: generated, import ${made!.importDir}`);
    }
    for (const step of steps) {
      if (step.how !== "mirror" || step.from.assetId !== undefined) continue;
      const { facing, from } = step;
      const source = result[from.facing];
      if (!source?.importDir || !source.grouping || !source.record) {
        fail(facing, "mirror", `its source ${from.facing} failed`);
        continue;
      }
      const of = ownFamily(source.grouping, p.action, from.facing);
      const mirrorName = `${p.action}-${facing}`;
      // The name the grouping model gave the source's family (its templates are keyed by it).
      const proposedName = of?.name;
      // A source family the grouping model named for the mirror's facing is the source's own:
      // renamed to its facing, so the mirror can take the name.
      if (of && of.name === mirrorName) {
        of.name = `${p.action}-${from.facing}`;
        if (of.facing !== undefined) of.facing = from.facing;
      }
      const ofName = of?.name ?? `${p.action}-${from.facing}`;
      const judged = judgeMirror(facing, from.facing);
      if (judged.failure) {
        fail(facing, "mirror", judged.failure, undefined, judged.handedness);
        continue;
      }
      // The mirror is judged by its source's motion template, as the source is: the family's own,
      // else the one the sheet's spec family declared or was decided.
      const { templates, judgedTemplates, spec: asked } = source.record;
      const template = [proposedName, ofName, asked?.animationFamily]
        .flatMap((n) => (n === undefined ? [] : [templates?.[n], judgedTemplates?.[n]]))
        .reduce((t, n) => t ?? n, of?.template);
      // A mirror of the same family the grouping model proposed would be a second family of this
      // facing (or of the same name), which write-families refuses: this one replaces it.
      // A dropped family's own frames are left to the person reviewing the grouping, in
      // `unassigned`; the source's family is never dropped.
      const dropped = source.grouping.families.filter(
        (f) =>
          f !== of &&
          (f.mirrorOf === ofName || f.mirrorOf === proposedName || f.name === mirrorName),
      );
      source.grouping.families = source.grouping.families.filter((f) => !dropped.includes(f));
      const freed = dropped.flatMap((f) => (f.mirrorOf === undefined ? (f.frames ?? []) : []));
      source.grouping.unassigned = [
        ...new Set([...(source.grouping.unassigned ?? []), ...freed]),
      ].sort((a, b) => a - b);
      source.grouping.families.push({
        name: mirrorName,
        mirrorOf: ofName,
        action: p.action,
        facing,
        reason: `The horizontal mirror of the ${p.rendering ? "rendered" : "generated"} ${p.action} facing ${from.facing}, each frame flipped in place.`,
        ...(template !== undefined && { template }),
        // A rendered source is written as drawn on its own frame: its mirror is too, on the
        // mirrored ground point.
        ...(of?.frame && { frame: of.frame }),
        ...(of?.frame &&
          of.anchor && { anchor: { x: of.frame.width - 1 - of.anchor.x, y: of.anchor.y } }),
      });
      await writeFile(
        join(source.importDir, GROUPING_FILE),
        `${JSON.stringify(source.grouping, null, 2)}\n`,
      );
      imports.push({
        facing,
        how: "mirror",
        importDir: source.importDir,
        ...(judged.handedness && { handedness: judged.handedness }),
      });
      lines.push(`${facing}: mirror of ${from.facing}, in import ${source.importDir}`);
    }
    const spentUsd = shared.spentUsd - start;
    const fields = withSharedText(
      {
        steps: shown,
        imports,
        spentUsd,
        ...(filtering.length > 0 && { filtering }),
        ...(ctx.run && { runDir: ctx.run.dir }),
      },
      sharedTexts(p.bible.value),
    );
    const human = [
      `$${spentUsd.toFixed(4)} spent`,
      ...lines,
      ...(imports.length > 0
        ? [
            `Review each import's grouping.json, set its status to confirmed and run write-families --import <dir> --target ${args.target}.`,
            `Then check the whole set: animation-qa --target ${args.target} --subject ${p.subject} --action ${p.action} --profile ${args.profile}`,
          ]
        : ["no facing is missing"]),
    ].join("\n");
    const failed = imports.filter((i) => i["failed"] !== undefined);
    if (failed.length > 0)
      return refusal(
        "qa_found_nothing",
        `${failed.length} facing(s) failed: ${failed.map((f) => f["facing"]).join(", ")}`,
        fields,
        human,
      );
    return { exitCode: 0, fields, human };
  },
});
