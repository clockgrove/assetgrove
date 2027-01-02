import { editStyleReferences } from "../style-references.ts";
import { editedFields } from "../image/edited-fields.ts";
import {
  isCandidateCrash,
  crashMessage,
  recordCrash,
  type CandidateCrash,
} from "../candidate-error.ts";
/**
 * `request_change` (design section 3.4): marked regions on a picked asset's current version become
 * a run of candidates. Each region is `<box|mask=PATH> [frame N|view N] [ref PATH]... : <note>`.
 * The job is a masked edit where the `edit` route's adapter declares `mask` for its model, otherwise
 * an edit of the whole image with the notes; a masked edit is delivered in place, every pixel outside
 * the regions the version's own. A frame region takes fix-frame's path, its regions sent as
 * a mask and fixed in place on such a route; a view region on a 3D
 * asset another round of the 3D kind with the note. The request asks for spend once, with each
 * region and note in the form, and runs through the executor and journal. Each region becomes an
 * `editing` annotation on the version (which turns `changes-requested`), its mask and references
 * copied into `<assetId>.review/<sha256>.<ext>`. Every candidate appears on `compare.png`, with its
 * `outsideChange`. On an audio asset every region is `t=<start>,<end> : <note>` in seconds and the
 * job is another round of the audio kind with the notes, with no compare sheet. Picking one
 * appends the version with `answers` naming the requests.
 */
import { withSettingsLoudness } from "../audio/profile.ts";
import { bindProvenance } from "../provenance-binding.ts";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { choiceLoops, defaultAnchor, profileFrame } from "../animation/run.ts";
import { figureEdges } from "../figure-room.ts";
import { FrameEdgeError, fixFrame, planFix } from "../animation/fix.ts";
import { splitStrip } from "../animation/strip.ts";
import { Budget, BudgetExceededError, runCapParts } from "../budget.ts";
import { Caller, concurrentCalls, RefusingCaller } from "../calls.ts";
import {
  compareRasters,
  comparisonFields,
  regionMask,
  turntableViews,
  writeCompareSheet,
} from "../compare.ts";
import type { Comparison, CompareRow } from "../compare.ts";
import { writeContactRows } from "../contact.ts";
import { paletteReads } from "../call-parameters.ts";
import { ConcurrentStopError, InputError, ProviderError } from "../errors.ts";
import { extensionOf as kindExtension, unavailableId } from "../extensions/errors.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import { runKindChecks } from "../generators/generator.ts";
import { fitEditedStill, stillFitNeedsPalette, stillGenerator } from "../generators/image.ts";
import type { Generator, KindCheck } from "../generators/generator.ts";
import { decodeImage, encodeModelPng, encodePng, stripBounds } from "../image/raster.ts";
import { isCutOut, STAGE_BACKGROUND_TOLERANCE } from "../postprocess.ts";
import { speckBound, wholeImageFigure } from "../sheet/slice.ts";
import { fullFrameOf } from "../full-frame.ts";
import { alphaThreshold, appliedColors, resolveStyle, type ResolvedStyle } from "../style.ts";
import { compositeMasked, sameShape, spliceMasked } from "../image/masked-edit.ts";
import type { Raster } from "../image/raster.ts";
import { BIBLE_PATH } from "../init.ts";
import { loadStyleBible } from "../inputs.ts";
import { gaitReferenceReads } from "../model3d/rig/references.ts";
import { declaresRig, rigReads } from "../model3d/rig/template.ts";
import { frameSize } from "../frames.ts";
import { imageSize } from "../model3d/scene.ts";
import { turntableFiles } from "../model3d/render.ts";
import { subjectBibleReferences } from "../model3d/views.ts";
import type { ImageSend } from "../local-use.ts";
import { loadAsset, locateAsset, withLibraryLock, writeAsset } from "../library/actions.ts";
import { pickedRecord } from "../library/picked.ts";
import { currentProvenance, freeChecks } from "../library/adopt.ts";
import type { LoadedAsset } from "../library/actions.ts";
import { sha256Hex } from "../library/canonical.ts";
import { anchorMembers, checkAnchor, versionExtent, stripGeometry } from "../library/extent.ts";
import { parseLfsPointer } from "../library/lfs.ts";
import { appendAnnotation, latestRunVersion, nextStamp, versionStatus } from "../library/review.ts";
import type { Annotation, AnnotationInput, Version, VersionStatus } from "../library/review.ts";
import { AssetIdError, writeAtomic } from "../library/write.ts";
import { missingCheck, pictureCheck } from "../picture-check.ts";
import { WORD_CHECK, checkPaintedWords, requireSeparateReader } from "../painted-words.ts";
import { specForNewRound } from "../kind-schemas.ts";
import { planStage, readRun, spendProfile, stage, writeRun } from "../loop.ts";
import type { RunRecord, StagedCandidate } from "../loop.ts";
import { modelEditSourceType, embedDigitalSourceType } from "../metadata.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { applyStability, kindQaRegistry, mergeFiltering } from "../qa/stability.ts";
import { parseRegions } from "../regions.ts";
import type { Region } from "../regions.ts";
import { sentImage } from "../image/sent.ts";
import { paletteLine, sha256, sharedTexts, sniffMediaType, withSharedText } from "../request.ts";
import {
  DEFAULT_RUNS,
  DRY_RUN_PROPERTY,
  ROUND_PROPERTY,
  RUNS_PROPERTY,
  buildWorkPlan,
  canonicalJson,
  jobOf,
  jobsOf,
  mergeJobs,
  paidBy,
  routesOf,
  specReads,
  styleBibleReads,
} from "../runs/plan.ts";
import { currentPromptPolicy, currentRunScope } from "../runs/journal.ts";
import type { PlanJob } from "../runs/plan.ts";
import { roleOf, shapedImageRoute } from "../routes.ts";
import { estimateClause, estimatedUsd, ledgerFor } from "../spend.ts";
import { projectDir } from "../tree/project.ts";
import { registrationPin, templatesFor, thresholdsFor } from "../animation/templates.ts";
import { planTemplateDecisions, TemplateChooser } from "../animation/template-choice.ts";
import { styleEdit } from "../image/style-edit.ts";
import type { TransformStep } from "../transform/types.ts";
import type {
  AssetSpec,
  Box,
  LoadedReference,
  Provenance,
  Reason,
  Size,
  StyleBible,
  TargetProfile,
} from "../types.ts";
import {
  creditLine,
  dryRunOutcome,
  formatRejections,
  formatWork,
  refusal,
  runOutcome,
} from "./result.ts";
import { defineCommand } from "./types.ts";
import type { RunContext } from "./types.ts";
import { musicSends } from "../audio/music-sends.ts";
import { noteRead, recordLocalSources } from "../local-use.ts";

export const DEFAULT_CHANGE_CANDIDATES = 2;

/** Core image QA's deterministic checks (src/qa.ts), which an edit can run on its own bytes. */
const FREE_CHECKS = new Set(["transparency", "frame-count", "palette"]);
/** The roles whose calls make media, which an edit's check never needs (src/routes.ts). */
const GENERATION_ROLES = new Set(["image", "edit", "model3d", "rig3d", "clips3d"]);
const MEDIA_FRAGMENTS = "http://www.w3.org/TR/media-frags/";
const SAFE_SEGMENT = /^(?!\.\.?$)[A-Za-z0-9._-]+$/;

interface RequestChangeArgs {
  address: string;
  region: string[];
  keepRest?: boolean;
  candidates?: number;
  bible?: string;
  cap?: number;
  runs?: string;
  workItem?: string;
  providerScript?: string;
  dryRun?: boolean;
  round?: number;
}

/** Which job the regions ask for (assumption 1 of the plan). */
type Job = "masked-edit" | "edit" | "fix-frame" | "3d-round" | "audio-round";

/** The file extension a media type names: its subtype, so no format list lives here. */
function extensionOf(mediaType: string): string {
  const subtype = (mediaType.split("/")[1] ?? "").split(/[+;]/)[0] ?? "";
  const clean = subtype.toLowerCase().replace(/[^a-z0-9]/g, "");
  return clean === "jpeg" ? "jpg" : clean || "bin";
}

function seedOf(text: string): number {
  return Number.parseInt(createHash("sha256").update(text).digest("hex").slice(0, 8), 16);
}

/** The run that made the asset: the newest version's run under the runs directory. */
async function sourceRun(asset: LoadedAsset, runsDir: string) {
  const made = latestRunVersion(asset.record);
  if (made === undefined)
    throw new InputError(
      `${asset.reviewPath} names no run that made ${asset.assetId}; request_change edits from that run's spec and profile`,
    );
  const id = made.run;
  if (!SAFE_SEGMENT.test(id))
    throw new InputError(
      `${asset.reviewPath} names the run "${id}", which is not one path segment`,
    );
  try {
    const source = await readRun(join(runsDir, id));
    return { source, made };
  } catch {
    throw new InputError(
      `the run ${id} that made ${asset.assetId} is not in ${runsDir}; give the runs directory that holds it with --runs`,
    );
  }
}

/** The job the regions ask for, refusing a mix (exit 2). */
function jobKind(
  regions: readonly Region[],
  is3d: boolean,
  isAudio: boolean,
): "still" | "frame" | "3d" | "audio" {
  if (regions.length === 0) throw new InputError("request_change needs at least one --region");
  const timed = regions.filter((r) => r.shape.kind === "time").length;
  if (isAudio) {
    if (timed < regions.length)
      throw new InputError(
        "a region on an audio asset marks a span of seconds: t=<start>,<end> : <note>",
      );
    return "audio";
  }
  if (timed > 0) throw new InputError("a time region marks audio; this asset is not audio");
  if (is3d) {
    if (regions.some((r) => r.view === undefined))
      throw new InputError(
        "a region on a 3D asset names its view (view N): the change is another round of the 3D kind",
      );
    return "3d";
  }
  if (regions.some((r) => r.view !== undefined))
    throw new InputError("view N names a view of a 3D asset; this asset is an image");
  const framed = regions.filter((r) => r.frame !== undefined).length;
  if (framed > 0 && framed < regions.length)
    throw new InputError(
      "give every region a frame N, or none: frame regions take fix-frame's path, the others edit the whole image",
    );
  return framed > 0 ? "frame" : "still";
}

// An unframed, opaque version can be a swatch. Painting a corner of it
// does not cut off a figure. Use the slicer's single-cell noise floor.
function hasSubject(original: Raster): boolean {
  if (isCutOut(original)) return true;
  const { mask } = wholeImageFigure(original, STAGE_BACKGROUND_TOLERANCE);
  const minimum = speckBound(mask.length);
  let area = 0;
  for (const pixel of mask) if (pixel && ++area >= minimum) return true;
  return false;
}

/**
 * The frame an edit of this version is fitted back to: the spec's frame size, else the
 * profile's, when the asset is a core still and the version is exactly one such frame. Undefined
 * for a profile with no frame size (the painted preset), whose edit is delivered as it came back.
 */
function stillFrameOf(
  spec: AssetSpec,
  profile: TargetProfile,
  size: Size | undefined,
): Size | undefined {
  if (
    !size ||
    (!profile.frames && (spec.frames?.width === undefined || spec.frames.height === undefined))
  )
    return undefined;
  const frame = frameSize(spec, profile);
  return size.width === frame.width && size.height === frame.height ? frame : undefined;
}

/**
 * Checks each frame region's `frame N` against the strip before any confirmation, as fix-frame
 * would after it: the strip must be a row of the profile's frames, with N among them and a
 * neighbour frame to copy from.
 */
function checkFrames(
  frames: ReadonlySet<number>,
  size: { width: number; height: number } | undefined,
  frame: { width: number; height: number },
): void {
  if (
    size === undefined ||
    frame.width < 1 ||
    size.height !== frame.height ||
    size.width % frame.width !== 0
  )
    throw new InputError(
      `a frame region needs a strip of ${frame.width}x${frame.height} frames${size ? `, not a ${size.width}x${size.height} image` : ""}`,
    );
  const count = size.width / frame.width;
  if (count < 2)
    throw new InputError("a frame region needs a strip of at least two frames, one to copy from");
  for (const f of frames)
    if (!Number.isInteger(f) || f < 1 || f > count)
      throw new InputError(`frame ${f} is not in the strip, which has ${count} frames`);
}

async function prepare(args: RequestChangeArgs, ctx: RunContext) {
  const candidates = args.candidates ?? DEFAULT_CHANGE_CANDIDATES;
  if (!Number.isInteger(candidates) || candidates < 1)
    throw new InputError(`invalid candidate count: ${candidates}`);
  const location = locateAsset(args.address);
  const asset = await loadAsset(location);
  const version = asset.record.versions.at(-1)!;
  const regions = parseRegions(args.region ?? [], { base: process.cwd() });
  const is3d = extname(asset.mediaPath).toLowerCase() === ".glb";
  if (!existsSync(asset.mediaPath))
    throw new InputError(`the working media ${asset.mediaPath} is missing`);
  const bytes = new Uint8Array(await readFile(asset.mediaPath));
  if (parseLfsPointer(bytes) !== undefined)
    throw new InputError(`${asset.mediaPath} is a Git LFS pointer; fetch its bytes first`);
  if (sha256Hex(bytes) !== version.sha256)
    throw new InputError(
      `${asset.mediaPath} differs from version ${asset.record.versions.length} of ${asset.assetId} (sha256 ${version.sha256}): adopt the hand edit with \`library adopt\` before requesting a change`,
    );
  const runsDir = resolve(args.runs ?? DEFAULT_RUNS);
  const { source, made } = await sourceRun(asset, runsDir);
  const registry = ctx.extensions ?? CORE_REGISTRY;
  const generators = [...registry.kinds];
  if (source.spec.kind === "speech")
    throw new InputError("stage another line with the picked cast and revised transcript");
  const generator = generators.find((g) => g.kind === source.spec.kind);
  const isAudio = generator?.media === "audio";
  const kind = jobKind(regions, is3d, isAudio);
  const picked = kind === "frame" ? pickedRecord(asset.mediaPath, asset.assetId) : undefined;
  const geometry =
    picked && stripGeometry(picked.record?.parameters, () => profileFrame(source.profile));
  const stripFrame = geometry?.frame;
  const profile = withSettingsLoudness(source.profile, ctx.settings.audio?.loudness);
  if (kind === "audio" || kind === "3d") {
    source.spec = specForNewRound(source.spec, profile, generator?.specSchema, ctx.log);
  }
  if (kind === "audio") {
    const extent = await versionExtent(asset, version);
    for (const r of regions)
      if (r.shape.kind === "time")
        checkAnchor({ time: { start: r.shape.start, end: r.shape.end } }, extent, asset.assetId);
  }
  const sourceCandidate = source.candidates.find((candidate) => candidate.id === made.candidate);
  // Only an adopted version has a newer record than the one in the run.
  let sourceProvenance = sourceCandidate?.provenance;
  if (made !== version) {
    if (!sourceCandidate)
      throw new InputError(`the run ${made.run} has no candidate for ${asset.assetId}`);
    sourceProvenance = await currentProvenance(
      asset,
      {
        profile: source.profile,
        spec: source.spec,
        bibleVersion: source.bibleVersion,
        mediaType: sourceCandidate.mediaType,
        extension: sourceCandidate.extension,
        fields: sourceCandidate.fields,
        provenance: sourceCandidate.provenance,
      },
      undefined,
      registry,
    );
  }
  const providers = await providerSet(args.providerScript, ctx);
  const routes = providers.routes;
  const { capUsd, capSource } = runCapParts(args.cap, ctx.settings);
  let job: Job;
  let jobs: PlanJob[];
  /** Whether a frame fix sends its region as a mask: its edit route's model takes one. */
  let frameMasks = false;
  let editStyle: ResolvedStyle | undefined;
  // Text a prompt carries besides the region notes: a frame fix names the family and the subject
  // (the asset id when the spec has no subject) in its template decision and fix prompt, and a 3D
  // round names the subject on its prompt's Subject: line, so the plan step checks them, free,
  // before the spend is confirmed.
  const promptText: string[] = [];
  let bible: Awaited<ReturnType<typeof loadStyleBible>> | undefined;
  let biblePath: string | undefined;
  let changeQa:
    | {
        generator: Generator;
        checks: KindCheck[];
        free: string[];
        plannedCalls: ReadonlyMap<string, number>;
      }
    | undefined;
  let palettes: Record<string, string> = {};
  let editFrame: Size | undefined;
  let fit: Size | undefined;
  if (kind === "audio") {
    const projectBible = join(projectDir(undefined, asset.dir), BIBLE_PATH);
    biblePath = args.bible ?? projectBible;
    if (args.bible === undefined && !existsSync(projectBible))
      throw new InputError(
        `another round of an audio kind needs a style bible: give it with --bible or add ${projectBible}`,
      );
    bible = await loadStyleBible(biblePath);
    promptText.push(source.spec.subject ?? source.spec.assetId ?? asset.assetId);
    const plan = planStage({
      spec: source.spec,
      profile,
      routes,
      generators,
      candidates,
      capUsd,
      bible: bible.value,
    });
    palettes = paletteReads([...plan.perCandidate, ...plan.perRequest]);
    jobs = mergeJobs([
      ...jobsOf(plan.perCandidate, routes, candidates),
      ...jobsOf(plan.perRequest, routes),
    ]);
    job = "audio-round";
  } else if (kind === "3d") {
    if (args.bible === undefined)
      throw new InputError(
        "a view region asks for another round of the 3D kind, which reads the style bible: give it with --bible",
      );
    biblePath = args.bible;
    bible = await loadStyleBible(biblePath);
    promptText.push(source.spec.subject ?? source.spec.assetId ?? asset.assetId);
    const plan = planStage({
      spec: source.spec,
      profile: source.profile,
      routes,
      generators,
      candidates,
      capUsd,
      bible: bible.value,
    });
    palettes = paletteReads([...plan.perCandidate, ...plan.perRequest]);
    // The request's own calls (the reference views it judges) are part of the confirmed spend.
    jobs = mergeJobs([
      ...jobsOf(plan.perCandidate, routes, candidates),
      ...jobsOf(plan.perRequest, routes),
    ]);
    job = "3d-round";
  } else {
    const route = routes["edit"];
    if (!route) throw new InputError('no model route for operation "edit"');
    const frames = new Set(regions.flatMap((r) => (r.frame !== undefined ? [r.frame] : [])));
    if (kind === "frame") {
      if (source.spec.paintedWords !== undefined)
        throw new InputError(
          "For a still with paintedWords, give regions without frame numbers so the edited picture can be checked",
        );
      checkFrames(frames, imageSize(bytes), stripFrame ?? profileFrame(source.profile));
      // This same choice supplies the mask to fixFrame when the forecast is run.
      frameMasks = providers.declares(route, "mask");
      promptText.push(
        source.spec.animationFamily ?? "strip",
        source.spec.subject ?? source.spec.assetId ?? asset.assetId,
      );
      // The frame fix pins the point the family's template keeps still: one motion-template
      // decision first when the spec declares no template and none is named for the family.
      jobs = [
        ...jobsOf(
          planTemplateDecisions(
            [
              {
                family: source.spec.animationFamily ?? "strip",
                subject: source.spec.subject ?? source.spec.assetId ?? asset.assetId,
                ...(source.spec.template !== undefined && { declared: source.spec.template }),
              },
            ],
            templatesFor(source.profile),
            routes,
          ),
          routes,
        ),
        ...jobsOf(planFix(routes, frameMasks), routes, candidates * frames.size),
      ];
      job = "fix-frame";
    } else {
      requireSeparateReader(source.spec, routes, "edit");
      if (source.spec.kind === stillGenerator.kind) {
        editFrame = imageSize(bytes);
        fit = stillFrameOf(source.spec, source.profile, editFrame);
      }
      jobs = [jobOf("edit", shapedImageRoute(route, editFrame), candidates)];
      job = providers.declares(route, "mask") ? "masked-edit" : "edit";
      const generator = generators.find((g) => g.kind === source.spec.kind);
      if (generator === undefined && kindExtension(source.spec.kind) !== undefined)
        throw unavailableId(source.spec.kind, "asset kind", ctx.settings.path);
      const declared = generator?.checks ?? [];
      const checks = declared.filter((check) => check.run !== undefined && check.mode !== "gated");
      // Exact checks whose reasons core's image QA computes in `generate` (src/qa.ts): run free on
      // the edited bytes, as `library adopt` does. Other declarations without `run` come from a
      // generation an edit does not make.
      const free = declared
        .filter((check) => check.run === undefined && check.mode === "exact")
        .map((check) => check.name)
        .filter((name) => FREE_CHECKS.has(name));
      if (generator !== undefined && (checks.length > 0 || free.length > 0)) {
        const plannedCalls = new Map([["edit", 1]]);
        changeQa = { generator, checks, free, plannedCalls };
        const projectBible = join(projectDir(undefined, asset.dir), BIBLE_PATH);
        if (checks.length > 0) {
          biblePath = args.bible ?? projectBible;
          if (args.bible === undefined && !existsSync(biblePath))
            throw new InputError(
              `the checks of ${generator.kind} need ${biblePath} or a style bible given with --bible`,
            );
        } else {
          // The bible supplies the fallback palette when the edit has no profile palette.
          biblePath = args.bible ?? (existsSync(projectBible) ? projectBible : undefined);
        }
        if (biblePath !== undefined) bible = await loadStyleBible(biblePath);
        if (checks.some((check) => check.mode === "model")) {
          // The kind's plan does not separate generation from check calls: reserve only its
          // judging calls (every role but generation's), since an edit makes no generation call.
          const planned = generator
            .planCandidate(source.spec, source.profile, routes)
            .filter(
              (call) => !GENERATION_ROLES.has(roleOf(call.operation, registry.operations) ?? ""),
            )
            .map((call) => {
              const { operation } = call;
              const route = routes[operation];
              if (!route) throw new InputError(`no model route for operation "${operation}"`);
              plannedCalls.set(operation, (plannedCalls.get(operation) ?? 0) + 1);
              return { ...call, model: route.model, estimatedCostUsd: route.estimatedCostUsd };
            });
          palettes = paletteReads(planned);
          jobs = mergeJobs([...jobs, ...jobsOf(planned, routes, candidates)]);
        } else if (source.spec.paintedWords) {
          // The kind's own plan, above, already counts the lettering's reading.
          plannedCalls.set("vision", 1);
          jobs.push(jobOf("vision", routes["vision"], candidates));
        }
      }
    }
    const color = source.profile.style?.color;
    const paletteStill = source.spec.kind === stillGenerator.kind && color?.rule === "palette";
    const needsPalette =
      ((kind === "frame" || paletteStill) &&
        color?.rule === "palette" &&
        color.palette === undefined) ||
      (fit !== undefined && stillFitNeedsPalette(source.profile));
    if (needsPalette && bible === undefined) {
      const projectBible = join(projectDir(undefined, asset.dir), BIBLE_PATH);
      biblePath = args.bible ?? (existsSync(projectBible) ? projectBible : undefined);
      if (biblePath !== undefined) bible = await loadStyleBible(biblePath);
    }
    if (kind === "frame" || paletteStill)
      editStyle = resolveStyle(source.profile.style, bible?.value.palette);
  }
  const reads: Record<string, string> = {};
  if (picked) reads["provenance"] = picked.path;
  regions.forEach((r, i) => {
    if (r.shape.kind === "mask") reads[`region${i + 1}/mask`] = r.shape.path;
    r.refs.forEach((path, j) => (reads[`region${i + 1}/ref${j + 1}`] = path));
  });
  if (bible !== undefined) Object.assign(reads, styleBibleReads("bible", bible));
  if (biblePath !== undefined && args.bible === undefined) reads["bible"] = biblePath;
  Object.assign(reads, palettes);
  if (kind === "3d" && declaresRig(source.profile)) {
    const dir = source.profileDir ?? process.cwd();
    Object.assign(
      reads,
      rigReads("profile", { value: source.profile, dir }),
      await gaitReferenceReads(source.spec, source.profile, dir),
    );
  }
  // An audio round sends its spec's edit parent or reference again: their bytes are in
  // the digest, so a master replaced after confirmation is another request.
  if (kind === "audio")
    Object.assign(reads, specReads("spec", { value: source.spec, dir: source.specDir }));
  // What the calls send: the version being edited, each region's mask and references, the palette
  // swatches and, for a 3D round, the subject's bible references. The bible's other images stay.
  const editRoutes = routesOf(jobs.filter((j) => j.operation === "edit"));
  const regionImages = regions.flatMap((r) => [
    ...(r.shape.kind === "mask" ? [r.shape.path] : []),
    ...r.refs,
  ]);
  const choice = await editStyleReferences({
    route: editRoutes.length ? providers.routes["edit"] : undefined,
    spec: source.spec,
    stateDir: ctx.settings.stateDir,
    biblePath: args.bible,
    projectFrom: asset.dir,
    ownPaths: [asset.mediaPath, ...regionImages],
  });
  Object.assign(reads, choice.reads);
  const sends: ImageSend[] = [
    ...(choice.sends ?? []),
    ...(kind !== "3d" && kind !== "audio"
      ? [
          { path: asset.mediaPath, ...(kind !== "frame" && { routes: editRoutes }) },
          ...regionImages.map((path) => ({ path, routes: editRoutes })),
        ]
      : []),
    ...(kind === "3d"
      ? [
          ...regionImages.map((path) => ({ path })),
          ...(bible !== undefined
            ? subjectBibleReferences(source.spec, bible.value).map((r) => ({
                path: r.path,
                baseDir: bible.dir,
              }))
            : []),
        ]
      : []),
    ...(kind === "audio" ? musicSends({ value: source.spec, dir: source.specDir }, jobs) : []),
    ...Object.values(palettes).map((path) => ({ path })),
  ];
  const work = await buildWorkPlan(requestChangeCommand, args, {
    spendProfile: () => spendProfile(source),
    promptAllow: ctx.settings.promptPolicy.allow,
    inputs: ["bible"],
    ...(choice.plan && { styleReferences: choice.plan }),
    sends,
    reads,
    hashes: {
      version: version.sha256,
      ...(kind === "audio" &&
        profile.audio?.loudness !== undefined && {
          "profile/audio.loudness": sha256Hex(canonicalJson(profile.audio.loudness)),
        }),
      ...(changeQa && {
        kindChecks: sha256Hex(
          canonicalJson({
            free: changeQa.free,
            checks: changeQa.checks.map(({ name, mode, version, operation, source }) => ({
              name,
              mode,
              version,
              operation,
              source,
            })),
            stability: changeQa.generator.stability,
            spec: source.spec,
            profile: source.profile,
            fields: sourceCandidate?.fields ?? {},
          }),
        ),
      }),
    },
    promptText: [...regions.map((r) => r.note), ...promptText],
    jobs,
    capUsd,
    capSource,
    paid: paidBy(providers, jobs),
    providers,
    candidates,
  });
  return {
    candidates,
    asset,
    version,
    bytes,
    regions,
    job,
    source,
    profile,
    sourceCandidate,
    sourceProvenance,
    stripFrame,
    stripAnchor: geometry?.anchor,
    adoptedSteps:
      made !== version
        ? sourceProvenance?.steps
        : sourceProvenance?.steps?.filter((step) => step.op === "human-edit"),
    providers,
    capUsd,
    bible,
    biblePath,
    choice,
    changeQa,
    editFrame,
    fit,
    frameMasks,
    editStyle,
    generators,
    work,
  };
}

/**
 * A media-fragment box selector for a box region, in percent of the image it was drawn on (design
 * section 3.1), so it fits a version of another size. A pixel box converts through `size`, the
 * frame's or the image's; only when no size is known (a 3D view) does it stay in pixels.
 */
function selectorOf(
  region: Region,
  size: { width: number; height: number } | undefined,
): Record<string, unknown> | undefined {
  if (region.shape.kind === "time")
    return anchorMembers({ time: region.shape })["selector"] as Record<string, unknown>;
  if (region.shape.kind !== "box") return undefined;
  const { unit, x, y, width, height } = region.shape;
  const pct = (value: number, of: number) => Number(((value * 100) / of).toFixed(4));
  // From both ends, so a box that stops at the edge doesn't round past 100.
  const span = (from: number, length: number, of: number) =>
    Number((pct(from + length, of) - pct(from, of)).toFixed(4));
  const value =
    unit === "percent"
      ? `xywh=percent:${x},${y},${width},${height}`
      : size !== undefined && size.width > 0 && size.height > 0
        ? `xywh=percent:${pct(x, size.width)},${pct(y, size.height)},${span(x, width, size.width)},${span(y, height, size.height)}`
        : `xywh=pixel:${x},${y},${width},${height}`;
  return { type: "FragmentSelector", conformsTo: MEDIA_FRAGMENTS, value };
}

/**
 * A region's mask or reference file as it is sent and kept beside the record, which may be
 * committed: without its metadata (`sentImage`), a reference as displayed and a mask with
 * its pixels as stored.
 */
async function sentFile(path: string, kind: "mask" | "reference") {
  let file: Uint8Array;
  try {
    file = new Uint8Array(await readFile(path));
  } catch {
    throw new InputError(`cannot read ${path}`);
  }
  return sentImage(file, path, { asStored: kind === "mask" });
}

/** Copies a mask or reference into `<assetId>.review/<sha256>.<ext>`; its path from the record. */
async function copyBeside(
  asset: LoadedAsset,
  path: string,
  kind: "mask" | "reference",
  written: string[],
): Promise<{ rel: string; bytes: Uint8Array; sha256: string }> {
  const { bytes, mediaType } = await sentFile(path, kind);
  const hash = sha256Hex(bytes);
  const rel = `${asset.assetId}.review/${hash}.${extensionOf(mediaType)}`;
  const full = join(asset.dir, rel);
  if (!existsSync(full)) {
    await writeAtomic(full, bytes);
    written.push(full);
  }
  return { rel, bytes, sha256: hash };
}

/**
 * Records the regions as editing annotations on the version, under the library lock, copying each
 * mask and reference beside the record. A resumed run finds its own annotations by `ag:run`.
 */
async function recordRequests(
  args: RequestChangeArgs,
  ctx: RunContext,
  prepared: {
    asset: LoadedAsset;
    version: Version;
    stripFrame?: Size;
    regions: Region[];
    bytes: Uint8Array;
    source: RunRecord;
  },
  runId: string,
): Promise<{ annotations: Annotation[]; files: string[]; state: VersionStatus }> {
  const location = locateAsset(args.address);
  return withLibraryLock(location, ctx.settings.stateDir, async () => {
    const asset = await loadAsset(location);
    const current = asset.record.versions.at(-1)!;
    if (current.sha256 !== prepared.version.sha256)
      throw new AssetIdError(
        "version_changed",
        `asset "${asset.assetId}" is now at version ${asset.record.versions.length} (sha256 ${current.sha256}), not the version ${prepared.version.sha256} this request was planned on; request the change again`,
      );
    const own = asset.record.annotations.filter(
      (a) => a.motivation === "editing" && (a as Record<string, unknown>)["ag:run"] === runId,
    );
    if (own.length > 0)
      return { annotations: own, files: [], state: versionStatus(asset.record, current.sha256) };
    const files: string[] = [];
    const created = nextStamp(asset.record);
    let record = asset.record;
    const ids: string[] = [];
    for (const region of prepared.regions) {
      const mask =
        region.shape.kind === "mask"
          ? await copyBeside(asset, region.shape.path, "mask", files)
          : undefined;
      const refs = [];
      for (const path of region.refs) refs.push(await copyBeside(asset, path, "reference", files));
      const selector = selectorOf(
        region,
        region.frame !== undefined
          ? (prepared.stripFrame ?? profileFrame(prepared.source.profile))
          : imageSize(prepared.bytes),
      );
      const input = {
        type: "Annotation",
        motivation: "editing",
        created,
        body: [
          { type: "TextualBody", purpose: "editing", value: region.note },
          ...refs.map((r) => ({ type: "SpecificResource", source: r.rel, purpose: "linking" })),
        ],
        target: {
          source: asset.resource,
          "ag:version": current.sha256,
          ...(region.frame !== undefined && { "ag:frame": region.frame }),
          ...(region.view !== undefined && { "ag:view": region.view }),
          ...(mask !== undefined && { "ag:mask": mask.rel }),
          ...(selector !== undefined && { selector }),
        },
        "ag:run": runId,
      } as AnnotationInput;
      const before = new Set(record.annotations.map((a) => a.id));
      record = appendAnnotation(record, input);
      const added = record.annotations.find((a) => !before.has(a.id));
      if (added !== undefined) ids.push(added.id);
    }
    const written = await writeAsset(asset, record);
    const annotations = record.annotations.filter((a) => ids.includes(a.id));
    return { annotations, files: [...files, ...written.files], state: written.state };
  });
}

/** Where a region lies, in words for the prompt. */
function whereOf(region: Region): string {
  if (region.shape.kind === "mask") return "in the area the mask marks";
  if (region.shape.kind === "time") return `from ${region.shape.start} s to ${region.shape.end} s`;
  const { unit, x, y, width, height } = region.shape;
  const u = unit === "percent" ? "%" : " px";
  return `in the area from ${x}${u} to ${x + width}${u} across and ${y}${u} to ${y + height}${u} down`;
}

function editPrompt(
  regions: readonly Region[],
  masked: boolean,
  keepRest: boolean,
  bible?: StyleBible,
): string {
  let next = 2;
  const lines = ["Reference image 1 is the current version of the asset."];
  for (const [i, r] of regions.entries())
    for (let j = 0; j < r.refs.length; j++)
      lines.push(`Reference image ${next++} is a reference for change ${i + 1}.`);
  lines.push(
    masked
      ? "Edit only the masked area; keep everything outside it exactly as it is."
      : "Edit it as each change below asks, in its own area.",
    ...regions.map((r, i) => `Change ${i + 1}, ${whereOf(r)}: ${r.note}`),
  );
  if (keepRest && !masked) lines.push("Keep everything outside these areas exactly as it is.");
  if (bible) lines.push(paletteLine(bible));
  lines.push(
    bible
      ? "Keep the subject, identity, design, style, framing and scale."
      : "Keep the subject, identity, design, palette, style, framing and scale.",
    "No text.",
  );
  return lines.join("\n");
}

/** A region's reference image as it leaves, the bytes `copyBeside` keeps. */
async function loadRef(path: string, role: string): Promise<LoadedReference> {
  const sent = await sentFile(path, "reference");
  return { role, path, ...sent, sha256: sha256(sent.bytes) };
}

/** One candidate made by the job, before it is staged. */
interface Made {
  bytes: Uint8Array;
  mediaType: string;
  provenance: Provenance;
  comparison?: Comparison;
  /** The candidate's image for the contact sheet. */
  image?: Raster;
  /** A still edit fitted to its frame: the fitted subject's box, the staged `bounds`. */
  bounds?: Box;
  /** What a frame repair's own checks noted. */
  reasons?: Reason[];
}

export const requestChangeCommand = defineCommand<RequestChangeArgs>({
  name: "request-change",
  tool: "request_change",
  summary: "make candidates of a new version from regions marked on a picked asset",
  details: `Marks regions on the current version of a picked asset (its card, media or review record)
and makes --candidates (default ${DEFAULT_CHANGE_CANDIDATES}) candidates of a new version, within the
cost cap in USD. A region is "<x,y,w,h|mask=PATH> [frame N|view N] [ref PATH]... : <note>", a box in
pixels or, with % on each value, in percent; paths resolve inside the project root. The job: a
masked edit when the edit route's adapter declares the mask capability for its model (a mask=PATH
region sends that file), delivered in place: only the masked pixels come from the edit, every other
pixel, alpha included, is the version's own; otherwise an edit of the whole image with the notes
(--keep-rest asks to keep the rest); frame regions take fix-frame's path, one edit per frame plus
one fix-scale decision per frame when its candidate scales differ, both in the confirmed spend (on
a mask route the frame's regions go as a mask and the frame is fixed in place, with no scale
decision); view regions on a 3D asset (1 front, 2 three-quarter, 3 side, 4 back) run another
round of the 3D kind with the note (--bible names the style bible); on an audio asset every region is
"t=<start>,<end> : <note>", seconds within the version's duration, and the job is another round of
the audio kind regenerated from its brief with the notes (--bible, else the project's BIBLE.md; no
compare.png, the contact sheet shows waveforms). The asset, the version's
sha256 and each region, note, mask and reference are in the request's digest; the notes pass the
prompt policy before the confirmation, and the spend form shows each region and note. Each region
becomes an editing annotation on the version (its state turns changes-requested), its mask and
references copied into <assetId>.review/<sha256>.<ext>. Still edits run the kind's registered exact
and model checks on the edited image, and a core image kind's free transparency, frame-count and
palette checks (using the resolved edit palette or the style bible when available). A still edit that comes back at another size than its
frame (the spec's frame size, else the profile's, when the version is one such frame) is fitted to it
by the still's own matte, fit and style steps first, its reasons and provenance (parameters.fit) naming
both sizes. Palette-bound stills always map the requested region to the palette in place, even without
a frame size or provider mask. Other unframed replies keep their size. Exact checks and model checks with qualified stability can
filter candidates. The run lists their rejections and writes only passing candidates as c<n>.<ext>
with provenance, contact.png and compare.png. With paintedWords the vision
route reads each edit's lettering, and filtered edits are kept as filtered-c<n>.<ext> for review.
The report shows each staged candidate's outsideChange (above 0.05 with the advisory reason
changed_outside_region). The same request again resumes from the run's journal or returns the finished run, paying for nothing twice. Pick a candidate with pick: the
version is appended with answers naming the requests. The run that made the asset is read from
--runs. --dry-run prints the planned calls and the forecast, and needs no key.`,
  input: {
    type: "object",
    properties: {
      address: {
        type: "string",
        description: "the asset's card, media or review record",
        placeholder: "<asset>",
      },
      region: {
        type: "array",
        items: { type: "string" },
        description:
          "a region and its note: <x,y,w,h|mask=PATH> [frame N|view N] [ref PATH]... : <note>, or t=<start>,<end> : <note> in seconds for audio",
        placeholder: "<region>",
      },
      keepRest: {
        type: "boolean",
        description: "ask the whole-image edit to keep everything outside the regions",
      },
      candidates: {
        type: "integer",
        minimum: 1,
        description: "how many candidates to make",
        default: DEFAULT_CHANGE_CANDIDATES,
      },
      bible: {
        type: "string",
        description:
          "the style bible for 3D view regions, frame palettes or still-edit checks (frames and stills default to the project's BIBLE.md)",
        placeholder: "<BIBLE.md>",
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
    required: ["address", "region"],
    additionalProperties: false,
  },
  positionals: [{ name: "address" }],
  effect: { readOnly: false, spends: "always", writes: "runs" },
  confirm: "spend",
  plan: async (args, ctx) => (await prepare(args, ctx)).work,
  async run(args, ctx) {
    const prepared = await prepare(args, ctx);
    const {
      candidates,
      asset,
      version,
      regions,
      job,
      source,
      profile,
      sourceCandidate,
      sourceProvenance,
      adoptedSteps,
      providers,
      capUsd,
      work,
      changeQa,
    } = prepared;
    const ledger = spendLedger(ctx, args.workItem);
    if (args.dryRun)
      return dryRunOutcome(work, formatWork("request-change", work), ledger, { job });
    if (
      ctx.run !== undefined &&
      // An audio round's digest holds its edit parent's or reference's bytes: a master
      // replaced after confirmation is another request.
      (changeQa !== undefined ||
        ctx.run.plan.inputs["kindChecks"] !== undefined ||
        job === "audio-round") &&
      ctx.run.plan.digest !== work.digest
    )
      return refusal(
        "plan_changed",
        "the change checks or their inputs changed after confirmation",
        {},
        "",
      );
    const dir = ctx.run?.dir ?? work.runDir;
    const promptPolicy = currentPromptPolicy(work.promptPolicy);
    const runId = basename(dir);
    const recorded = await recordRequests(args, ctx, prepared, runId);
    const answers = recorded.annotations.map((a) => a.id);
    const budget = new Budget(capUsd, ledgerFor(ledger, providers, await spendProfile(source)));
    const crashes: CandidateCrash[] = [];
    const staged: StagedCandidate[] = [];
    const rows: CompareRow[] = [];
    const shown: Array<{ number: number; images: Raster[] }> = [];
    const outside: Record<string, unknown>[] = [];
    let before: Raster | undefined;
    const changeRequest = { asset: asset.assetId, version: version.sha256, answers };
    let run: RunRecord;

    if (job === "3d-round" || job === "audio-round") {
      const bible = prepared.bible!;
      const note = regions
        .map((r) =>
          r.shape.kind === "time"
            ? `From ${r.shape.start} s to ${r.shape.end} s: ${r.note}`
            : `In view ${r.view}: ${r.note}`,
        )
        .join("\n");
      const staging = await stage({
        spec: source.spec,
        specDir: source.specDir,
        bible: bible.value,
        bibleDir: bible.dir,
        profile: job === "audio-round" ? profile : source.profile,
        ...(job === "3d-round" &&
          source.profileDir !== undefined && { profileDir: source.profileDir }),
        routes: providers.routes,
        provider: providers,
        generators: prepared.generators,
        runsDir: dirname(dir),
        runId,
        candidates,
        capUsd,
        ledger,
        note,
        log: ctx.log,
        stateDir: ctx.settings.stateDir,
        ...(promptPolicy && { promptPolicy }),
      });
      run = staging.run;
      if (job === "3d-round") {
        const n = regions[0]!.view!;
        const viewRegions = regions.filter((r) => r.view === n);
        // The version's view: its turntable render in the library, else the one its run staged.
        const sourceRender = turntableFiles(sourceCandidate?.artifacts ?? [])[n - 1]?.file;
        const beforeView =
          turntableViews(asset.mediaPath)[n - 1] ??
          (sourceRender !== undefined
            ? join(resolve(args.runs ?? DEFAULT_RUNS), source.runId, sourceRender)
            : undefined);
        for (const [i, c] of run.candidates.entries()) {
          const after = turntableFiles(c.artifacts ?? [])[n - 1]?.file;
          if (beforeView === undefined || after === undefined) continue;
          const comparison = await compareRasters(
            decodeImage(new Uint8Array(await readFile(beforeView))),
            decodeImage(new Uint8Array(await readFile(join(dir, after)))),
            viewRegions,
          );
          rows.push({ number: i + 1, comparison });
          outside.push({ id: c.id, ...comparisonFields(comparison) });
        }
      }
    } else {
      const errors: string[] = [];
      let stopped: string | undefined;
      const qaRegistry = changeQa && kindQaRegistry(changeQa.generator, CORE_REGISTRY.kinds);
      const editBibleVersion =
        changeQa && prepared.bible ? prepared.bible.value.version : source.bibleVersion;
      let filtering: NonNullable<RunRecord["filtering"]> = [];
      const rejections: NonNullable<RunRecord["rejections"]> = [];
      const original = decodeImage(prepared.bytes);
      before = original;
      const subjectEdit =
        source.spec.kind === stillGenerator.kind &&
        (prepared.fit !== undefined || hasSubject(original));
      const mediaType = sniffMediaType(prepared.bytes) ?? "image/png";
      const current: LoadedReference = {
        role: "the current version",
        path: asset.resource,
        mediaType,
        bytes: prepared.bytes,
        sha256: version.sha256,
        ...((local) => local && { local })(
          noteRead(asset.mediaPath, asset.resource, prepared.bytes),
        ),
      };
      const refs: LoadedReference[] = [];
      for (const [i, r] of regions.entries())
        for (const path of r.refs) refs.push(await loadRef(path, `reference for change ${i + 1}`));
      let mask: LoadedReference | undefined;
      if (job === "masked-edit") {
        const only = regions.length === 1 ? regions[0]!.shape : undefined;
        let maskBytes: Uint8Array | undefined;
        let maskPath = "regions";
        if (only?.kind === "mask") {
          const file = (await sentFile(only.path, "mask")).bytes;
          const decoded = decodeImage(file);
          if (decoded.width === before.width && decoded.height === before.height) {
            maskBytes = file;
            maskPath = only.path;
          }
        }
        maskBytes ??= encodeModelPng(await regionMask(regions, before.width, before.height));
        mask = {
          role: "mask",
          path: maskPath,
          mediaType: "image/png",
          bytes: maskBytes,
          sha256: sha256(maskBytes),
        };
      }
      // A route without mask support still supplies only the requested palette pixels.
      const region = mask
        ? decodeImage(mask.bytes)
        : job === "edit" && prepared.editStyle
          ? await regionMask(regions, original.width, original.height)
          : undefined;
      const editType = modelEditSourceType(sourceProvenance?.digitalSourceType);
      const frames = [
        ...new Set(regions.flatMap((r) => (r.frame !== undefined ? [r.frame] : []))),
      ].sort((a, b) => a - b);
      const callers = Array.from(
        { length: candidates },
        (_, index) =>
          new Caller({
            provider: providers,
            budget,
            routes: providers.routes,
            index,
            log: ctx.log,
            styleReferences: { operations: ["edit"], references: prepared.choice.references },
            ...(changeQa && { plannedCalls: changeQa.plannedCalls }),
          }),
      );
      type Image = Awaited<ReturnType<Caller["image"]>>;
      type Done = { made: Made } | { image: Image; decoded: Raster } | { error: unknown };
      const family = source.spec.animationFamily ?? "strip";
      const subject = source.spec.subject ?? source.spec.assetId ?? asset.assetId;
      // Only a frame fix reads the profile's frame size: a profile with none edits a still whole.
      const frame =
        job === "fix-frame"
          ? (prepared.stripFrame ?? profileFrame(source.profile))
          : { width: 0, height: 0 };
      // The motion-template decision is shared by every candidate: asked once, on the first
      // candidate's caller, before the others start. Each candidate reuses its answer, or its failure.
      const templates = new TemplateChooser(templatesFor(source.profile), callers[0]);
      const choose = () =>
        templates.choose({
          family,
          subject,
          ...(source.spec.template !== undefined && { declared: source.spec.template }),
        });
      if (job === "fix-frame") choose().catch(() => {});
      const { frameMasks } = prepared;
      const fitColor =
        prepared.fit && prepared.bible
          ? stillGenerator.deliveryColor?.(source.profile, prepared.bible.value.palette)
          : undefined;
      const prompt = editPrompt(
        regions,
        job === "masked-edit",
        args.keepRest === true,
        prepared.bible &&
          appliedColors(prepared.bible.value, fitColor ?? source.profile.style?.color),
      );
      const outcomes: Array<Done | undefined> = new Array(candidates);
      // The lowest-indexed candidate's own fatal error, the one a serial run would have met first.
      let fatal: { index: number; error: unknown } | undefined;
      try {
        await concurrentCalls(
          callers.map((caller, index) => async (): Promise<void> => {
            try {
              if (job === "fix-frame") {
                const anchor = prepared.stripAnchor ?? defaultAnchor(frame);
                let strip = original;
                let provenance: Provenance | undefined = sourceProvenance;
                const choice = await choose();
                const pin = registrationPin(choice.template, source.profile, source.spec.gait);
                const edges: Reason[] = [];
                // Serial within the candidate: each frame is fixed from the strip the last one left.
                for (const f of frames) {
                  const count = splitStrip(strip, frame).length;
                  const fixed = await fixFrame({
                    strip,
                    frame,
                    anchor,
                    family,
                    pin,
                    loop: choiceLoops(choice),
                    groundTolerance: thresholdsFor(source.profile).groundTolerance,
                    subject,
                    index: f,
                    from: { neighbour: f > 1 ? f - 1 : Math.min(2, count) },
                    style: prepared.editStyle!,
                    call: caller,
                    // The decision chose the pin of every candidate's fix, so each candidate's
                    // provenance records it once, with its first fixed frame.
                    ...(choice.record !== undefined &&
                      f === frames[0] && { decisions: [choice.record] }),
                    note: regions
                      .filter((r) => r.frame === f)
                      .map((r) => `${whereOf(r)} of the frame: ${r.note}`)
                      .join("\n"),
                    // On a route that takes a mask, the frame's regions go as one.
                    ...(frameMasks && {
                      mask: await regionMask(
                        regions.filter((r) => r.frame === f),
                        frame.width,
                        frame.height,
                      ),
                    }),
                    ...(provenance !== undefined && { provenance }),
                    stripPath: asset.resource,
                    license: source.profile.license,
                    bibleVersion: source.bibleVersion,
                  });
                  strip = fixed.strip;
                  provenance = fixed.provenance;
                  if (fixed.edge) edges.push(fixed.edge);
                }
                let worst: Comparison | undefined;
                for (const f of frames) {
                  const comparison = await compareRasters(
                    splitStrip(original, frame)[f - 1]!,
                    splitStrip(strip, frame)[f - 1]!,
                    regions.filter((r) => r.frame === f),
                  );
                  if (worst === undefined || comparison.outsideChange > worst.outsideChange)
                    worst = comparison;
                }
                outcomes[index] = {
                  made: {
                    bytes: encodePng(strip),
                    mediaType: "image/png",
                    provenance: provenance!,
                    ...(worst !== undefined && { comparison: worst }),
                    image: strip,
                    reasons: edges,
                  },
                };
              } else {
                const image = await caller.image(
                  "edit",
                  prompt,
                  [current, ...refs],
                  seedOf(`${runId}:${index}`),
                  { frame: prepared.editFrame, ...(mask !== undefined && { mask }) },
                );
                outcomes[index] = { image, decoded: decodeImage(image.bytes) };
              }
            } catch (error) {
              if (
                error instanceof ProviderError ||
                error instanceof BudgetExceededError ||
                isCandidateCrash(error)
              ) {
                outcomes[index] = { error };
                return;
              }
              if (!(error instanceof ConcurrentStopError) && !(fatal && fatal.index < index))
                fatal = { index, error };
              throw error;
            }
          }),
        );
      } catch (error) {
        fatal ??= { index: 0, error };
      }
      const createdAt = new Date().toISOString();
      const editRecord = (): RunRecord => ({
        runId,
        runDir: dir,
        ...(promptPolicy && { promptPolicy }),
        createdAt,
        spec: source.spec,
        specDir: source.specDir,
        profile: source.profile,
        ...(source.profileDir !== undefined && { profileDir: source.profileDir }),
        bibleVersion: editBibleVersion,
        capUsd,
        estimateUsd: work.forecastUsd,
        spentUsd: budget.spentUsd,
        requested: candidates,
        candidates: staged,
        ...(stopped && { stopped }),
        filtered: errors.length + rejections.length,
        ...(crashes.length && { crashes }),
        errors,
        ...(rejections.length > 0 && { rejections }),
        ...(filtering.length > 0 && { filtering }),
        changeRequest,
      });
      // Serial from here: a candidate's checks, files and record are made in index order, and a
      // fatal error is thrown after the candidates before it, where a serial run would have thrown it.
      for (let index = 0; index < (fatal?.index ?? candidates); index++) {
        const caller = callers[index]!;
        const done = outcomes[index];
        if (done === undefined) break;
        let step = job === "fix-frame" ? "frame repair" : "edit decoding";
        try {
          if ("error" in done && done.error instanceof FrameEdgeError) {
            rejections.push({
              candidate: index + 1,
              reasons: [done.error.rejection],
              costUsd: caller.records.reduce((sum, record) => sum + (record.costUsd ?? 0), 0),
            });
            continue;
          }
          if ("error" in done) throw done.error;
          let made: Made;
          let checkReasons: Reason[];
          let filtered = false;
          if ("made" in done) {
            made = done.made;
            checkReasons = made.reasons ?? [];
          } else {
            step = "edit fitting";
            let { image, decoded } = done;
            const seed = seedOf(`${runId}:${index}`);
            // A resized framed still already gets its style during fitting.
            const fit = prepared.fit;
            let fitted:
              | { record: Record<string, unknown>; steps: TransformStep[]; bounds: Box }
              | undefined;
            const fitReasons: Reason[] = [];
            if (
              fit !== undefined &&
              (decoded.width !== fit.width || decoded.height !== fit.height)
            ) {
              const from = { width: decoded.width, height: decoded.height };
              if (prepared.bible === undefined && stillFitNeedsPalette(source.profile))
                throw new InputError(
                  "the fit maps it onto the style bible's palette; give the bible with --bible",
                );
              const result = fitEditedStill(decoded, {
                before: original,
                region,
                spec: source.spec,
                profile: source.profile,
                palette: prepared.bible?.value.palette ?? [],
              });
              fitReasons.push(...result.edges);
              const fittedBytes = encodePng(result.image);
              image = { ...image, bytes: fittedBytes, mediaType: "image/png" };
              decoded = result.image;
              fitted = {
                record: {
                  from,
                  to: { ...fit },
                  ...(result.matteBackgrounds && { matteBackgrounds: result.matteBackgrounds }),
                },
                steps: result.steps,
                bounds: result.bounds,
              };
              fitReasons.push({
                check: "fit",
                passed: true,
                reason: `the edit came back ${from.width}x${from.height} and was fitted to the ${fit.width}x${fit.height} frame as a still is`,
                source: "deterministic",
              });
            }
            let styleStep: TransformStep | undefined;
            // Keep the raw backdrop for matte detection. Restore outside pixels after styling
            // so even an earlier hand edit there survives byte for byte.
            const appliedRegion =
              region && (prepared.editStyle || sameShape(original, decoded)) ? region : undefined;
            if (appliedRegion) {
              decoded = compositeMasked(original, decoded, appliedRegion);
              if (!fitted && prepared.editStyle) {
                const styled = styleEdit(decoded, prepared.editStyle);
                styleStep = styled.step;
                decoded = spliceMasked(original, styled.raster, appliedRegion);
              }
              image = { ...image, bytes: encodePng(decoded), mediaType: "image/png" };
              // The staged bounds are the composite's own visible figure, not the fitted raster's
              // (docs/handoff.md); a full frame keeps the whole frame, as its fit gives.
              if (fitted !== undefined && fullFrameOf(source.spec) === undefined)
                fitted.bounds =
                  stripBounds(
                    decoded,
                    { width: decoded.width, height: decoded.height },
                    1,
                    alphaThreshold(source.profile.style),
                  ) ?? fitted.bounds;
            }
            // Only the masked pixels of an in-place edit come from the model.
            // The fitted path already checked the whole source before cropping.
            if (
              !fitted &&
              (subjectEdit || (source.spec.kind === stillGenerator.kind && isCutOut(decoded)))
            ) {
              fitReasons.push(...figureEdges(source.spec, [decoded], appliedRegion, original));
            }
            step = "edit QA";
            checkReasons = fitReasons;
            if (changeQa && qaRegistry) {
              const free = new Set(changeQa.free);
              const reasons = (
                free.size === 0
                  ? []
                  : await freeChecks(
                      image.bytes,
                      sourceProvenance ?? ({} as Provenance),
                      prepared.biblePath,
                      {
                        style: {
                          ...source.profile.style,
                          ...(fitted && fitColor && { color: fitColor }),
                        },
                        original: prepared.bytes,
                      },
                    )
              ).filter((reason) => free.has(reason.check));
              const words = source.spec.paintedWords;
              if (words)
                reasons.push(
                  await pictureCheck(() => checkPaintedWords(caller, decoded, words)).catch(
                    (error) => missingCheck(WORD_CHECK, "vision", error),
                  ),
                );
              if (changeQa.checks.length > 0)
                reasons.push(
                  ...(await runKindChecks(
                    changeQa.checks,
                    {
                      spec: source.spec,
                      profile: source.profile,
                      bible: prepared.bible!.value,
                      output: {
                        bytes: image.bytes,
                        mediaType: image.mediaType,
                        extension: extensionOf(image.mediaType),
                        fields: sourceCandidate?.fields ?? {},
                      },
                    },
                    caller,
                    () =>
                      new RefusingCaller(
                        `an exact check of ${source.spec.kind} makes no provider call`,
                      ),
                  )),
                );
              const qa = applyStability(reasons, providers.routes, {
                checks: qaRegistry.checks,
                entries: qaRegistry.entries,
                undeclared: "advisory",
              });
              filtering = mergeFiltering(filtering, qa.filtering);
              checkReasons = [...fitReasons, ...qa.reasons];
              filtered = checkReasons.some((reason) => !reason.passed && !reason.shadow);
              if (filtered && !source.spec.paintedWords) {
                rejections.push({
                  candidate: index + 1,
                  reasons: checkReasons,
                  costUsd: caller.records.reduce((sum, record) => sum + (record.costUsd ?? 0), 0),
                });
                ctx.log(`candidate ${index + 1}/${candidates}: filtered by QA`);
                continue;
              }
            }
            const calls = caller.records;
            const provenance: Provenance = {
              ...(sourceProvenance ?? ({} as Provenance)),
              ...(promptPolicy && { promptPolicy }),
              route: calls.map((c) => c.route).join(" + "),
              models: [...new Set(calls.map((c) => c.model))],
              prompt,
              parameters: {
                changeOf: { asset: asset.assetId, version: version.sha256, answers },
                ...(region !== undefined && {
                  ...(mask && { mask: { path: mask.path, sha256: mask.sha256 } }),
                  composite: "masked pixels from the edit, every other pixel the version's own",
                }),
                ...(fitted !== undefined && { fit: fitted.record }),
              },
              seed,
              requestIds: calls.map((c) => c.requestId),
              referenceHashes: [
                current.sha256,
                ...refs.map((r) => r.sha256),
                ...(calls[0]?.styleReferences ?? []).map((r) => r.sha256),
                ...calls.slice(1).flatMap((c) => c.referenceHashes),
              ],
              bibleVersion: editBibleVersion,
              startedAt: calls[0]?.startedAt ?? "",
              finishedAt: calls[calls.length - 1]?.finishedAt ?? "",
              costUsd: calls.reduce((sum, c) => sum + (c.costUsd ?? 0), 0),
              calls,
              digitalSourceType: editType,
            };
            delete provenance.steps;
            const steps = [...(adoptedSteps ?? []), ...(fitted?.steps ?? [])];
            if (styleStep) steps.push(styleStep);
            if (steps.length > 0) provenance.steps = steps;
            step = "edit comparison";
            made = {
              bytes: image.bytes,
              mediaType: image.mediaType,
              provenance,
              comparison: await compareRasters(original, decoded, regions),
              image: decoded,
              ...(fitted !== undefined && { bounds: fitted.bounds }),
            };
          }
          step = "edit output preparation";
          const id = `c${index + 1}`;
          const extension = extensionOf(made.mediaType);
          const stem = filtered ? `filtered-${id}` : id;
          const file = `${stem}.${extension}`;
          const bytes = embedDigitalSourceType(
            made.bytes,
            made.mediaType,
            made.provenance.digitalSourceType!,
          );
          await writeFile(join(dir, file), bytes);
          await writeFile(
            join(dir, `${stem}.provenance.json`),
            `${JSON.stringify(bindProvenance(made.provenance, bytes), null, 2)}\n`,
          );
          if (filtered) {
            rejections.push({
              candidate: index + 1,
              id,
              file,
              extension,
              mediaType: made.mediaType,
              sha256: sha256(bytes),
              provenance: made.provenance,
              reasons: checkReasons,
              costUsd: made.provenance.costUsd,
            });
            ctx.log(`candidate ${index + 1}/${candidates}: filtered by QA`);
            continue;
          }
          const output = editedFields(sourceCandidate, source.profile, made.image);
          const numbers = made.comparison ? comparisonFields(made.comparison) : undefined;
          staged.push({
            id,
            file,
            mediaType: made.mediaType,
            extension,
            sha256: sha256(bytes),
            reasons: [...(numbers?.reasons ?? []), ...checkReasons],
            ...output,
            ...(made.bounds !== undefined && { fields: { ...output.fields, bounds: made.bounds } }),
            provenance: made.provenance,
          });
          if (currentRunScope()?.checkpoint) await writeRun(dir, editRecord());
          if (made.comparison) {
            rows.push({ number: index + 1, comparison: made.comparison });
            outside.push({ id, ...numbers });
          }
          if (made.image) shown.push({ number: index + 1, images: [made.image] });
        } catch (error) {
          if (isCandidateCrash(error)) {
            const crash = await recordCrash(dir, index + 1, step, error, caller.records);
            crashes.push(crash);
            errors.push(crashMessage(crash));
            continue;
          }
          if (!(error instanceof ProviderError) && !(error instanceof BudgetExceededError))
            throw error;
          if (error instanceof BudgetExceededError) stopped ??= error.message;
          errors.push(`candidate ${index + 1}: ${error.message}`);
        }
      }
      if (fatal) throw fatal.error;
      const contact = await writeContactRows(dir, shown, [before]);
      run = editRecord();
      if (contact) run.contactSheet = contact.file;
    }
    run.changeRequest = changeRequest;
    await writeRun(dir, run);
    const compareSheet = rows.length > 0 ? await writeCompareSheet(dir, rows) : undefined;
    if (compareSheet) recordLocalSources(compareSheet, [asset.mediaPath]);
    const fields = {
      runDir: dir,
      asset: asset.assetId,
      version: version.sha256,
      state: recorded.state,
      job,
      requests: recorded.annotations.map((a) => ({
        id: a.id,
        ...(typeof a.target !== "string" &&
          a.target["ag:frame"] !== undefined && { frame: a.target["ag:frame"] }),
        ...(typeof a.target !== "string" &&
          a.target["ag:view"] !== undefined && { view: a.target["ag:view"] }),
      })),
      spentUsd: run.spentUsd,
      ...(run.credits !== undefined && { credits: run.credits }),
      ...(estimatedUsd(run.credits) > 0 && { spentEstimatedUsd: estimatedUsd(run.credits) }),
      candidates: run.candidates.map((c) => ({
        id: c.id,
        file: c.file,
        sha256: c.sha256,
        ...outside.find((o) => o["id"] === c.id),
        ...((changeQa || c.reasons.length > 0) && { reasons: c.reasons }),
      })),
      errors: run.errors,
      ...(run.rejections && { rejections: run.rejections }),
      ...(run.filtering && { filtering: run.filtering }),
      files: recorded.files,
      ...(run.contactSheet && { contactSheet: run.contactSheet }),
      ...(compareSheet && { compareSheet: "compare.png" }),
    };
    const human = [
      `${run.candidates.length} of ${candidates} candidate(s) for ${asset.assetId} (${job}), $${run.spentUsd.toFixed(4)} spent${estimateClause(run.credits)}`,
      ...(run.credits ?? []).map(creditLine),
      `requests ${answers.join(", ")} on version ${asset.record.versions.length} (${recorded.state})`,
      ...fields.candidates.flatMap((c) => [
        `  ${c.file}${"outsideChange" in c ? `  outsideChange ${String(c.outsideChange)}` : ""}`,
        ...(c.reasons ?? []).map((r) => `    ${r.check}: ${r.reason}`),
      ]),
      ...run.errors,
      ...formatRejections(run, dir),
      ...(run.candidates.length > 0
        ? [`pick one with: assetgrove pick --run ${dir} --candidate <id> --target <project>`]
        : []),
    ].join("\n");
    const result = prepared.bible
      ? withSharedText(fields, sharedTexts(prepared.bible.value))
      : fields;
    return runOutcome(run, result, human);
  },
});
