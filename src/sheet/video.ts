/**
 * The video route of an animation family (#821): an image-to-video model animates the character
 * from its key pose (optionally to a last frame), which keeps identity across motion better than
 * an image model drawing frame by frame. Assetgrove keeps only frames: the approved FFmpeg decodes
 * the clip, one loop of the motion template's frame count is chosen (no repeated first frame, the
 * last leading into the first), and the chosen frames go through the sheet import path as a
 * generated sheet does: slicing, background removal to the style profile, the grouping proposal,
 * then registration, style and animation QA when the families are written.
 */
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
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
import { decodeImage, encodePng } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
import { DEFAULT_CAP_USD } from "../loop.ts";
import {
  frameGrid,
  loadBibleInputs,
  loadReference,
  sha256,
  styleNotes,
  subjectOf,
  withNote,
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
import type { AssetSpec, LoadedReference, StyleBible, TargetProfile } from "../types.ts";
import { SHEET_BLOB_LIMIT } from "./blobs.ts";
import { SliceError } from "./slice.ts";
import { importGenerated, motionLines, sheetColumns, templateRequest } from "./generate.ts";
import type { GenerateSheetOptions } from "./generate.ts";

/** The clip's length asked for, in seconds: room for a cycle or two at the model's frame rate. */
export const VIDEO_DURATION_S = 5;
/** The flat colour a frame's transparency is flattened onto before it is sent: video has no alpha. */
export const VIDEO_BACKGROUND: [number, number, number] = [0xe8, 0xe8, 0xe8];
/** The gutter, in px, between the chosen frames on the sheet handed to the import. */
const GUTTER = 16;

export interface GenerateVideoCycleOptions extends GenerateSheetOptions {
  /** The first frame when the spec has no keyPose (path relative to the spec's folder). */
  firstFrame?: string;
  /** The frame the clip ends on, which bounds the motion (in-betweening). */
  lastFrame?: string;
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
): PlannedCall[] {
  if (!spec.animationFamily) throw new InputError("a video cycle spec needs an animationFamily");
  const grid = frameGrid(spec, profile, 1);
  if (grid.count < 2) throw new InputError("a video cycle spec needs frames.count of at least 2");
  return [
    ...planTemplateDecisions([templateRequest(spec)], templatesFor(profile), routes),
    ...[
      VIDEO_OPERATION,
      ...Array<string>(SHEET_BLOB_LIMIT).fill(SHEET_BLOB_OPERATION),
      "vision",
    ].map((operation) => {
      const route = routes[operation];
      if (!route) throw new InputError(`no model route for operation "${operation}"`);
      return { operation, model: route.model, estimatedCostUsd: route.estimatedCostUsd };
    }),
  ];
}

/** The video request, composed from the spec and the bible, never typed freehand. */
export function buildVideoPrompt(
  spec: AssetSpec,
  bible: StyleBible,
  grid: FrameGrid,
  bounded: boolean,
  motion: string[] = [],
): string {
  const subject = subjectOf(spec);
  const description = bible.subjects?.[subject]?.description;
  return [
    description ? `Subject: ${subject}, ${description}.` : `Subject: ${subject}.`,
    `Animate the character in the first frame through a "${spec.animationFamily}" animation cycle, performed in place.`,
    "The same character throughout: identical design, colours, proportions and scale. The whole figure stays in view, uncropped, with the feet on one ground line.",
    bounded
      ? "The clip ends on the given last frame."
      : "Repeat the cycle steadily so that the character returns to the first frame's pose.",
    ...motion,
    `Frames will be cut into ${grid.count}-frame game sprites of ${grid.frame.width}x${grid.frame.height} px, so keep the silhouette readable.`,
    "Static camera: no camera motion, pan, zoom or cut.",
    `Palette: ${bible.palette.join(", ")}.`,
    ...styleNotes(spec, bible).map((note) => `Style note: ${note}`),
    "Plain flat uniform light background, no scenery, no shadow on the ground, no text.",
  ].join("\n");
}

/** A frame flattened onto the flat background, as PNG: video models take no transparency. */
function flattened(reference: LoadedReference, role: string): LoadedReference {
  const raster = decodeImage(reference.bytes);
  const [br, bg, bb] = VIDEO_BACKGROUND;
  for (let i = 0; i < raster.data.length; i += 4) {
    const a = (raster.data[i + 3] as number) / 255;
    raster.data[i] = Math.round((raster.data[i] as number) * a + br * (1 - a));
    raster.data[i + 1] = Math.round((raster.data[i + 1] as number) * a + bg * (1 - a));
    raster.data[i + 2] = Math.round((raster.data[i + 2] as number) * a + bb * (1 - a));
    raster.data[i + 3] = 255;
  }
  const bytes = encodePng(raster);
  return { role, path: reference.path, mediaType: "image/png", bytes, sha256: sha256(bytes) };
}

function videoExtension(mediaType: string): string {
  return /^video\/(webm|quicktime)$/.test(mediaType)
    ? mediaType === "video/webm"
      ? "webm"
      : "mov"
    : "mp4";
}

/**
 * Generates one video cycle and imports its chosen frames. The whole forecast is reserved against
 * the cap, and the decode's approval checked, before the video is paid for.
 */
export async function generateVideoCycle(
  options: GenerateVideoCycleOptions,
): Promise<Awaited<ReturnType<typeof importGenerated>>> {
  const { spec, bible, profile, routes } = options;
  const plan = planVideoCycle(spec, profile, routes);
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

  const call = new Caller({
    provider: options.provider,
    ...(options.providerName !== undefined && { providerName: options.providerName }),
    budget,
    routes,
    ...(options.now !== undefined && { now: options.now }),
  });
  const inputs = await loadBibleInputs(spec, bible, options.bibleDir);
  const given = [spec.keyPose, options.firstFrame, options.lastFrame].filter(
    (p): p is string => p !== undefined,
  );
  if (given.length > 0) requireInsideProject(given, options.specDir, "the video's frames");
  const keyPose: LoadedReference[] = spec.keyPose
    ? [await loadReference(spec.keyPose, "key pose (approved)", options.specDir)]
    : [];
  const start =
    keyPose[0] ??
    (options.firstFrame !== undefined
      ? await loadReference(options.firstFrame, "first frame", options.specDir)
      : identity?.references[0]);
  if (start === undefined)
    throw new InputError(
      "the video route starts from a key pose: give the spec a keyPose, give --first-frame, or give a subject with an identity lock",
    );
  const end =
    options.lastFrame !== undefined
      ? await loadReference(options.lastFrame, "last frame", options.specDir)
      : undefined;
  const frames = {
    first: flattened(start, "first frame"),
    ...(end !== undefined && { last: flattened(end, "last frame") }),
  };
  const bounded = end !== undefined;

  const choice = await new TemplateChooser(templatesFor(profile), call).choose(
    templateRequest(spec),
  );
  const prompt = withNote(
    buildVideoPrompt(spec, bible, grid, bounded, motionLines(choice.template, options.brief)),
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
    durationS: VIDEO_DURATION_S,
    seed,
  });
  const generationCalls = [...call.records];
  const videoSha = sha256(video.bytes);
  const decoded = await decodeVideo(
    video.bytes,
    `the ${VIDEO_OPERATION} call's clip`,
    options.decode,
  );
  const cycle = chooseCycleFrames(decoded.frames, grid.count, { bounded });
  const chosen = cycle.frames.map((i) => decoded.frames[i] as Raster);
  const columns = sheetColumns(grid.count);
  const sheet = encodePng(joinSheet(chosen, columns, GUTTER, borderColour(chosen[0] as Raster)));
  const model = routes[VIDEO_OPERATION]!.model;
  const file = `video.${videoExtension(video.mediaType)}`;
  const ref = (r: LoadedReference) => ({ path: r.path, sha256: r.sha256 });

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
          ...(keyPose[0] && { keyPose: ref(keyPose[0]) }),
          firstFrame: { ...ref(start), sent: ref(frames.first) },
          ...(end !== undefined &&
            frames.last && { lastFrame: { ...ref(end), sent: ref(frames.last) } }),
          video: {
            file,
            sha256: videoSha,
            mediaType: video.mediaType,
            durationS: VIDEO_DURATION_S,
          },
          decode: {
            ...decoded.decodedBy,
            ...(decoded.fps !== undefined && { fps: decoded.fps }),
            frames: decoded.frames.length,
            tool: decoded.tool,
          },
          cycle,
          sheet: {
            gutter: GUTTER,
            background: `#${borderColour(chosen[0] as Raster)
              .map((c) => c.toString(16).padStart(2, "0"))
              .join("")}`,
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
