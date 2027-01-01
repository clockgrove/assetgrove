import { COPY_VIDEO_ARGS } from "../silent-video.ts";
import { checkLastFrame, museAspect, museVideo } from "../muse-video.ts";
/**
 * The video route of an animation family: an image-to-video model animates the character
 * from its key pose (optionally to a last frame), which keeps identity across motion better than
 * an image model drawing frame by frame. Assetgrove keeps only frames: the approved FFmpeg decodes
 * the clip, one loop of the motion template's frame count is chosen (no repeated first frame, the
 * last leading into the first), and the chosen frames go through the sheet import path as a
 * generated sheet does: slicing, background removal to the style profile, the grouping proposal,
 * then registration, style and animation QA when the families are written.
 */
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { chooseCycleFrames, borderColour, joinSheet } from "../animation/video-cycle.ts";
import { decodeVideo, requireVideoDecodeApproval } from "../animation/video-decode.ts";
import { templatesFor } from "../animation/templates.ts";
import { planTemplateDecisions, TemplateChooser } from "../animation/template-choice.ts";
import type { ApprovalGate } from "../approvals.ts";
import { requireInsideProject } from "../bible.ts";
import { Budget } from "../budget.ts";
import { Caller } from "../calls.ts";
import { InputError, ProviderError } from "../errors.ts";
import type { PlannedCall } from "../generators/generator.ts";
import { checkIdentityRecord } from "../identity.ts";
import type { IdentityRecordCheck } from "../identity.ts";
import jpeg from "jpeg-js";
import { clearBackdrop } from "../image/segment.ts";
import { opaqueSides, touchedSides } from "../figure-room.ts";
import { checkPixelCount } from "../image/size.ts";
import {
  createRaster,
  opaqueBox,
  decodeImage,
  encodeReferencePng,
  encodePng,
} from "../image/raster.ts";
import { loadSourceReference, sourcePath, splitImageArg } from "../image/region.ts";
import { resampleTo } from "../image/resample.ts";
import type { Raster } from "../image/raster.ts";
import { DEFAULT_CAP_USD } from "../loop.ts";
import {
  checkLikeness,
  frameGrid,
  loadBibleInputs,
  loadReference,
  sha256,
  styleNotes,
  subjectOf,
  withNote,
  partReference,
} from "../request.ts";
import type { FrameGrid } from "../request.ts";
import {
  IDENTITY_CAST_OPERATION,
  IDENTITY_CHECK_OPERATION,
  SHEET_BLOB_OPERATION,
  VIDEO_OPERATION,
} from "../routes.ts";
import type { Routes } from "../routes.ts";
import { ledgerFor } from "../spend.ts";
import { resolveStyle } from "../style.ts";
import type {
  AssetSpec,
  CallRecord,
  LoadedReference,
  StyleBible,
  TargetProfile,
} from "../types.ts";
import { SHEET_BLOB_LIMIT } from "./blobs.ts";
import { planGroupingCall } from "./group.ts";
import { wholeImageFigure, SliceError } from "./slice.ts";
import {
  importGenerated,
  motionEnding,
  motionLines,
  promptLoops,
  sheetColumns,
  templateRequest,
} from "./generate.ts";
import type { GenerateSheetOptions } from "./generate.ts";

/** The clip's length asked for, in seconds: room for a cycle or two at the model's frame rate. */
export const VIDEO_DURATION_S = 5;
/** The flat colour a frame's transparency is flattened onto before it is sent: video has no alpha. */
export const VIDEO_BACKGROUND: [number, number, number] = [0xe8, 0xe8, 0xe8];
/**
 * The base64 the frames of one request may take inline, in bytes: the AI Gateway refuses an async
 * video job over 300 KB ("too large to persist", HTTP 413), and the frames go inline, as no hosted
 * URL is at hand. Measured live: a 160 KB frame was still refused, as the job keeps
 * the frame more than once; 120 KB leaves room for two copies, the prompt and the options.
 */
export const VIDEO_INLINE_LIMIT = 120_000;
/** The JPEG quality of a frame too large to go inline as PNG. */
const SENT_JPEG_QUALITY = 90;
/** The gutter, in px, between the chosen frames on the sheet handed to the import. */
const GUTTER = 16;

export interface GenerateVideoCycleOptions extends GenerateSheetOptions {
  /** The first frame when the spec has no keyPose (path relative to the spec's folder). */
  firstFrame?: string;
  /** The frame the clip ends on, which bounds the motion (in-betweening). */
  lastFrame?: string;
  /**
   * The subject's identity-lock references, loaded whatever the identity scoring mode: the first
   * is the clip's first frame when neither a keyPose nor a firstFrame is given.
   */
  lockReferences?: LoadedReference[];
  /** The approval gate the FFmpeg decode runs under, checked before the video is paid for. */
  decode: { gate: ApprovalGate; projectDir: string };
}

/**
 * The calls one video cycle makes: the motion-template decision when none is declared or named,
 * the video, up to SHEET_BLOB_LIMIT `sheet-blob` decisions on the chosen frames, and the grouping.
 */
export function planVideoCycle(
  spec: AssetSpec,
  profile: TargetProfile,
  routes: Routes,
  lastFrame?: string,
): PlannedCall[] {
  checkLikeness(spec, false);
  if (!spec.animationFamily) throw new InputError("a video cycle spec needs an animationFamily");
  const grid = frameGrid(spec, profile, 1);
  if (grid.count < 2) throw new InputError("a video cycle spec needs frames.count of at least 2");
  return [
    ...planTemplateDecisions([templateRequest(spec)], templatesFor(profile), routes),
    ...[VIDEO_OPERATION, ...Array<string>(SHEET_BLOB_LIMIT).fill(SHEET_BLOB_OPERATION)].map(
      (operation) => {
        const route = routes[operation];
        if (!route) throw new InputError(`no model route for operation "${operation}"`);
        if (operation === VIDEO_OPERATION) checkLastFrame(route.model, lastFrame);
        return { operation, model: route.model, estimatedCostUsd: route.estimatedCostUsd };
      },
    ),
    planGroupingCall(routes),
  ];
}

/** The video request, composed from the spec and the bible, never typed freehand. */
export function buildVideoPrompt(
  spec: AssetSpec,
  bible: StyleBible,
  grid: FrameGrid,
  bounded: boolean,
  motion: string[] = [],
  loop = true,
): string {
  const subject = subjectOf(spec);
  const description = bible.subjects?.[subject]?.description;
  return [
    description ? `Subject: ${subject}, ${description}.` : `Subject: ${subject}.`,
    loop
      ? `Animate the character in the first frame through a "${spec.animationFamily}" animation cycle, performed in place.`
      : `Animate the character in the first frame through one "${spec.animationFamily}" action, performed in place, once over the whole clip.`,
    "The same character throughout: identical design, colours, proportions and scale. The whole figure stays in view, uncropped, with the feet on one ground line.",
    bounded ? "The clip ends on the given last frame." : motionEnding(loop, "video"),
    ...motion,
    `Frames will be cut into ${grid.count}-frame game sprites of ${grid.frame.width}x${grid.frame.height} px, so keep the silhouette readable.`,
    "Static camera: no camera motion, pan, zoom or cut.",
    `Palette: ${bible.palette.join(", ")}.`,
    ...styleNotes(spec, bible).map((note) => `Style note: ${note}`),
    "Plain flat uniform light background, no scenery, no shadow on the ground, no text.",
  ].join("\n");
}

/** How a frame was turned into the frame sent: the flat colour, and the encoding and size it fits in. */
export interface SentFrame extends LoadedReference {
  encoding: { format: "png" | "jpeg"; width: number; height: number; quality?: number };
}

const DEFAULT_ASPECT = [16, 9] as const;

// A flat opaque backdrop counts as room too. If there is no distinguishable
// background (including a solid swatch), protect the entire supplied picture.
function pose(reference: LoadedReference) {
  const image = decodeImage(reference.bytes);
  let box = opaqueBox(image);
  let cleared = false;
  if (!image.data.some((a, i) => i % 4 === 3 && a !== 255)) {
    const { mask } = wholeImageFigure(image);
    const sides = touchedSides(image, undefined, undefined, (i) => mask[i / 4] === 1);
    cleared = mask.includes(1) && clearBackdrop(image, mask);
    // Protect the full extent of ambiguous edge-touching art, even when
    // its backdrop can be extended cleanly onto the padded canvas.
    if (cleared && !sides.length) box = opaqueBox(image);
  }
  return { image, cleared, box: box ?? { x: 0, y: 0, width: image.width, height: image.height } };
}

// Align the source canvases by their centres, then translate them together.
// Never move one pose independently to make its own silhouette fit.
function canvases(references: LoadedReference[], airborne: boolean, model: string) {
  const poses = references.map(pose);
  const width = Math.max(...poses.map((p) => p.image.width));
  const height = Math.max(...poses.map((p) => p.image.height));
  const aspect = model === museVideo.model ? museAspect(width, height) : DEFAULT_ASPECT;
  const [W, H] = aspect;
  const placed = poses.map(({ image, box, cleared }) => ({
    image,
    cleared,
    box,
    x: Math.floor((width - image.width) / 2),
    y: Math.floor((height - image.height) / 2),
  }));
  const left = Math.min(...placed.map((p) => p.x + p.box.x));
  const right = Math.max(...placed.map((p) => p.x + p.box.x + p.box.width));
  const top = Math.min(...placed.map((p) => p.y + p.box.y));
  const bottom = Math.max(...placed.map((p) => p.y + p.box.y + p.box.height));
  // Integer margins round outwards. Grow only by whole aspect-ratio units.
  const minimum = Math.max(
    width / W,
    height / H,
    (right - left) / (W * 0.6),
    (bottom - top) / (H * (airborne ? 0.4 : 0.6)),
  );
  for (let units = Math.ceil(minimum); ; units++) {
    const w = W * units,
      h = H * units;
    const mx = Math.ceil(w / 5),
      my = Math.ceil(h / 5);
    const minX = Math.max(0, mx - left);
    const minY = Math.max(0, Math.ceil((h * (airborne ? 2 : 1)) / 5) - top);
    const maxX = Math.min(w - width, w - mx - right);
    const maxY = Math.min(h - height, h - my - bottom);
    if (maxX < minX || maxY < minY) continue;
    const dx = Math.min(maxX, Math.max(minX, Math.floor((w - width) / 2)));
    const dy = Math.min(maxY, Math.max(minY, Math.floor((h - height) / 2)));
    checkPixelCount({ width: w, height: h }, "video canvas");
    // Restore an existing backdrop only when neither endpoint needs padding.
    const unchanged = placed.every(({ image }) => image.width === w && image.height === h);
    const images = placed.map(({ image, x, y, cleared }) => {
      if (unchanged) {
        if (cleared) for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
        return image;
      }
      const canvas = createRaster(w, h);
      const offset = (dy + y) * w + dx + x;
      for (let row = 0; row < image.height; row++)
        canvas.data.set(
          image.data.subarray(row * image.width * 4, (row + 1) * image.width * 4),
          (offset + row * w) * 4,
        );
      return canvas;
    });
    return { images, aspect };
  }
}

/**
 * A frame flattened onto the flat background, since video models take no transparency, then fit
 * into `inlineBytes` of base64: kept as PNG when it fits, else JPEG at SENT_JPEG_QUALITY, shrunk by
 * 3/4 steps until it fits.
 */
export function sentFrame(
  reference: LoadedReference,
  role: string,
  inlineBytes: number,
  canvas?: Raster,
  targetWidth?: number,
  [W, H]: readonly [number, number] = DEFAULT_ASPECT,
): SentFrame {
  let raster = canvas ?? decodeImage(reference.bytes);
  const [br, bg, bb] = VIDEO_BACKGROUND;
  for (let i = 0; i < raster.data.length; i += 4) {
    const a = (raster.data[i + 3] as number) / 255;
    raster.data[i] = Math.round((raster.data[i] as number) * a + br * (1 - a));
    raster.data[i + 1] = Math.round((raster.data[i + 1] as number) * a + bg * (1 - a));
    raster.data[i + 2] = Math.round((raster.data[i + 2] as number) * a + bb * (1 - a));
    raster.data[i + 3] = 255;
  }
  const fits = (bytes: Uint8Array) => Math.ceil(bytes.length / 3) * 4 <= inlineBytes;
  const frame = (bytes: Uint8Array, mediaType: string, encoding: SentFrame["encoding"]) => ({
    ...partReference({ role, path: reference.path, mediaType, bytes }, reference),
    encoding,
  });
  const png = targetWidth ? undefined : encodeReferencePng(raster);
  if (png && fits(png))
    return frame(png, "image/png", { format: "png", width: raster.width, height: raster.height });
  const original = raster;
  for (let scale = (targetWidth ?? original.width) / original.width; ; scale *= 0.75) {
    if (scale < 1) {
      const units = Math.max(1, Math.round((original.width * scale) / W));
      const size = canvas
        ? { width: units * W, height: units * H }
        : {
            width: Math.max(1, Math.round(original.width * scale)),
            height: Math.max(1, Math.round(original.height * scale)),
          };
      raster = resampleTo(
        original,
        size.width / original.width,
        { x: 0, y: 0 },
        size,
        "antialiased",
      );
    }
    const bytes = new Uint8Array(jpeg.encode(raster, SENT_JPEG_QUALITY).data);
    if (fits(bytes) || raster.width <= 16 || raster.height <= 16)
      return frame(bytes, "image/jpeg", {
        format: "jpeg",
        width: raster.width,
        height: raster.height,
        quality: SENT_JPEG_QUALITY,
      });
  }
}

export const clipEdges = opaqueSides;

function hex(colour: readonly number[]): string {
  return `#${colour.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

function videoExtension(mediaType: string): string {
  if (mediaType === "video/x-matroska") return "mkv";
  return /^video\/(webm|quicktime)$/.test(mediaType)
    ? mediaType === "video/webm"
      ? "webm"
      : "mov"
    : "mp4";
}

/** The record kept beside a paid clip that gave no frames to import. */
export const REFUSED_CLIP_RECORD = "clip.json";

/**
 * A paid clip that cannot yield a complete strip of whole figures. The clip
 * (when separable from sound) and its generation record are kept in the imports directory; `spentUsd` is what the run spent.
 */
export class ClipError extends InputError {
  readonly kept: string;
  readonly spentUsd: number;
  constructor(message: string, kept: string, spentUsd: number) {
    super(message);
    this.name = "ClipError";
    this.kept = kept;
    this.spentUsd = spentUsd;
  }
}

async function keepRefusedClip(
  options: GenerateVideoCycleOptions,
  bytes: Uint8Array | undefined,
  reason: string,
  spentUsd: number,
  generation: { prompt: string; parameters: Record<string, unknown>; calls: CallRecord[] },
): Promise<ClipError> {
  const now = options.now?.() ?? new Date();
  const importDir = resolve(
    options.importsDir,
    `${now.toISOString().replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`,
  );
  await mkdir(importDir, { recursive: true });
  const file = (generation.parameters["video"] as { file?: string }).file;
  if (file && bytes) await writeFile(join(importDir, file), bytes);
  const record = {
    createdAt: now.toISOString(),
    assetId: options.spec.assetId,
    file,
    refused: reason,
    generation,
    costUsd: generation.calls.reduce((sum, c) => sum + (c.costUsd ?? 0), 0),
  };
  await writeFile(join(importDir, REFUSED_CLIP_RECORD), `${JSON.stringify(record, null, 2)}\n`);
  if (!file) {
    const path = join(importDir, REFUSED_CLIP_RECORD);
    return new ClipError(`${reason}. The generation record is kept at ${path}`, path, spentUsd);
  }
  const kept = join(importDir, file);
  return new ClipError(
    `${reason}. The generated clip is kept at ${kept}, with its generation record in ${join(importDir, REFUSED_CLIP_RECORD)}`,
    kept,
    spentUsd,
  );
}

/**
 * Generates one video cycle and imports its chosen frames. The whole forecast is reserved against
 * the cap, and the decode's approval checked, before the video is paid for.
 */
export async function generateVideoCycle(
  options: GenerateVideoCycleOptions,
): Promise<Awaited<ReturnType<typeof importGenerated>>> {
  const { spec, bible, profile, routes } = options;
  const plan = planVideoCycle(spec, profile, routes, options.lastFrame);
  const model = routes[VIDEO_OPERATION]!.model;
  const grid = frameGrid(spec, profile, 1);
  const capUsd = options.capUsd ?? DEFAULT_CAP_USD;
  const budget = new Budget(capUsd, ledgerFor(options.ledger, options.provider, profile));
  const identity = options.identity;
  const scoring = identity !== undefined && identity.settings.mode !== "off";
  const estimate =
    plan.reduce((sum, c) => sum + c.estimatedCostUsd, 0) +
    (scoring
      ? (identity.settings.question === "cast"
          ? routes[IDENTITY_CAST_OPERATION]!.estimatedCostUsd
          : routes.identity.estimatedCostUsd) +
        (identity.settings.mode === "enforce"
          ? routes[IDENTITY_CHECK_OPERATION]!.estimatedCostUsd
          : 0)
      : 0);
  budget.check(estimate, "a video cycle and its grouping proposal");
  // The frames are decoded by the approved FFmpeg: refused here, before any spend, when not approved.
  await requireVideoDecodeApproval(options.decode.gate, options.decode.projectDir);

  if (model === museVideo.model)
    await requireVideoDecodeApproval(
      options.decode.gate,
      options.decode.projectDir,
      COPY_VIDEO_ARGS,
    );
  const call = new Caller({
    videoDecode: options.decode,
    provider: options.provider,
    ...(options.providerName !== undefined && { providerName: options.providerName }),
    budget,
    routes,
    ...(options.now !== undefined && { now: options.now }),
  });
  const inputs = await loadBibleInputs(spec, bible, options.bibleDir);
  const given = [
    spec.keyPose,
    options.firstFrame && splitImageArg(options.firstFrame, "--first-frame", options.specDir).path,
    options.lastFrame && splitImageArg(options.lastFrame, "--last-frame", options.specDir).path,
  ].filter((p): p is string => p !== undefined && p !== "");
  if (given.length > 0) requireInsideProject(given, options.specDir, "the video's frames");
  const keyPose: LoadedReference[] = spec.keyPose
    ? [await loadReference(spec.keyPose, "key pose (approved)", options.specDir)]
    : [];
  const start =
    keyPose[0] ??
    (options.firstFrame !== undefined
      ? await loadSourceReference(
          options.firstFrame,
          "--first-frame",
          "first frame",
          options.specDir,
        )
      : (options.lockReferences ?? identity?.references)?.[0]);
  if (start === undefined)
    throw new InputError(
      "the video route starts from a key pose: give the spec a keyPose, give --first-frame, or give a subject with an identity lock",
    );
  const end =
    options.lastFrame !== undefined
      ? await loadSourceReference(options.lastFrame, "--last-frame", "last frame", options.specDir)
      : undefined;
  const inlineBytes = VIDEO_INLINE_LIMIT / (end !== undefined ? 2 : 1);
  const bounded = end !== undefined;

  const choice = await new TemplateChooser(templatesFor(profile), call).choose(
    templateRequest(spec),
  );
  const {
    images: [firstCanvas, lastCanvas],
    aspect,
  } = canvases(
    end ? [start, end] : [start],
    choice.template !== undefined && choice.template.contact !== "all",
    model,
  );
  let first = sentFrame(start, "first frame", inlineBytes, firstCanvas, undefined, aspect);
  let last = end && sentFrame(end, "last frame", inlineBytes, lastCanvas);
  while (last && end && first.encoding.width !== last.encoding.width) {
    if (first.encoding.width > last.encoding.width)
      first = sentFrame(start, "first frame", inlineBytes, firstCanvas, last.encoding.width);
    else last = sentFrame(end, "last frame", inlineBytes, lastCanvas, first.encoding.width);
  }
  const frames = { first, ...(last && { last }) };
  const loop = promptLoops(choice.template);
  const prompt = withNote(
    buildVideoPrompt(spec, bible, grid, bounded, motionLines(choice.template, options.brief), loop),
    options.note,
  );
  const seed = Number.parseInt(sha256(new TextEncoder().encode(prompt)).slice(0, 8), 16);
  let recordCheck: IdentityRecordCheck | undefined;
  if (identity !== undefined && identity.settings.mode === "enforce") {
    recordCheck = await checkIdentityRecord({
      caller: call,
      record: identity.record,
      references: identity.references,
      edges: resolveStyle(profile.style, bible.palette).edges,
    });
    if (!recordCheck.checked)
      throw new ProviderError(`the identity record check could not run: ${recordCheck.reason}`);
  }
  const video = await call.video(VIDEO_OPERATION, prompt, frames, {
    aspectRatio: `${aspect[0]}:${aspect[1]}`,
    durationS: VIDEO_DURATION_S,
    seed,
  });
  const generationCalls = [...call.records];
  if ("unreadableSha256" in video) {
    throw await keepRefusedClip(
      options,
      undefined,
      "No silent video track could be recovered",
      budget.spentUsd,
      {
        prompt,
        parameters: {
          technique: "video",
          animationFamily: spec.animationFamily,
          video: { sha256: video.unreadableSha256, mediaType: video.mediaType },
        },
        calls: generationCalls,
      },
    );
  }
  const videoSha = sha256(video.bytes);
  const file = `video.${videoExtension(video.mediaType)}`;
  const videoRecord = {
    file,
    sha256: videoSha,
    mediaType: video.mediaType,
    durationS: VIDEO_DURATION_S,
  };
  let decoded: Awaited<ReturnType<typeof decodeVideo>>;
  let cycle: ReturnType<typeof chooseCycleFrames>;
  try {
    decoded = await decodeVideo(video.bytes, `the ${VIDEO_OPERATION} call's clip`, options.decode);
    for (const [index, frame] of decoded.frames.entries()) {
      const sides = clipEdges(frame, options.slice?.tolerance);
      if (sides.length)
        throw new InputError(`clip frame ${index + 1} touches the ${sides.join(", ")} edge`);
    }
    cycle = chooseCycleFrames(decoded.frames, grid.count, { bounded, loop });
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    // The clip was paid for: keep it and how it was made, as a refused sheet is kept.
    throw await keepRefusedClip(options, video.bytes, error.message, budget.spentUsd, {
      prompt,
      parameters: { technique: "video", animationFamily: spec.animationFamily, video: videoRecord },
      calls: generationCalls,
    });
  }
  const chosen = cycle.frames.map((i) => decoded.frames[i] as Raster);
  const columns = sheetColumns(grid.count);
  const sheet = encodePng(joinSheet(chosen, columns, GUTTER, borderColour(chosen[0] as Raster)));

  // The transforms between the frame given and the frame sent: composited onto the flat colour,
  // then encoded (and shrunk) to go inline.
  const sent = (r: SentFrame) => ({
    path: r.path,
    sha256: r.sha256,
    flattenedOnto: hex(VIDEO_BACKGROUND),
    encoding: r.encoding,
  });

  let result: Awaited<ReturnType<typeof importGenerated>>;
  try {
    result = await importGenerated(options, {
      call,
      budget,
      inputs,
      grid,
      choice,
      keyPose,
      ...(recordCheck && { recordCheck }),
      sheet,
      sheetPath: `(frames of a clip generated by ${model})`,
      tool: model,
      slice: { ...options.slice, count: grid.count, grid: { columns } },
      generation: {
        prompt,
        parameters: {
          technique: "video",
          animationFamily: spec.animationFamily,
          requestedFrames: grid.count,
          columns,
          ...(keyPose[0] && { keyPose: sourcePath(keyPose[0]) }),
          firstFrame: { ...sourcePath(start), sent: sent(frames.first) },
          ...(end !== undefined &&
            frames.last && { lastFrame: { ...sourcePath(end), sent: sent(frames.last) } }),
          video: videoRecord,
          decode: {
            ...decoded.decodedBy,
            ...(decoded.fps !== undefined && { fps: decoded.fps }),
            frames: decoded.frames.length,
            tool: decoded.tool,
          },
          cycle,
          sheet: {
            gutter: GUTTER,
            background: hex(borderColour(chosen[0] as Raster)),
          },
        },
        calls: generationCalls,
      },
    });
  } catch (error) {
    // A refused import keeps its sheet and record; the clip is kept beside them.
    if (error instanceof SliceError && error.kept !== undefined)
      await writeFile(join(dirname(error.kept), file), video.bytes);
    throw error;
  }
  // The clip is kept beside its import, so the strip replays from its record.
  await writeFile(join(result.importDir, file), video.bytes);
  return result;
}
