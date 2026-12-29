/**
 * Renders a 3D model (`.glb`) at the profile's fixed parallel camera into a staged run: a still at
 * the rest pose or the frames of one clip as a strip, styled by the profile, with the model's path
 * and hash in provenance and the ground point's pixel in the fields (docs/rendered-sprites.md).
 */
import { declarer } from "../machine-identity.ts";
import { createHash } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { joinStrip } from "../animation/strip.ts";
import { InputError } from "../errors.ts";
import { framesOf } from "../frames.ts";
import type { KindTraits } from "../frames.ts";
import { applyStyle } from "../image/apply-style.ts";
import { createRaster, encodePng, stripBounds } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
import { resampleTo } from "../image/resample.ts";
import { loadProfile, readBytes, readJson } from "../inputs.ts";
import { licenseFields } from "../license.ts";
import { noteRead } from "../local-use.ts";
import { writeRun } from "../loop.ts";
import type { RunRecord, StagedCandidate } from "../loop.ts";
import {
  DIGITAL_SOURCE_TYPES,
  embedDigitalSourceType,
  metadataStep,
  readDigitalSourceType,
  sourceDeclaration,
} from "../metadata.ts";
import type { DigitalSourceType } from "../metadata.ts";
import type { Glb, GltfDocument } from "../model3d/glb.ts";
import { assertGlbPath, parseGlb } from "../model3d/glb.ts";
import { imageRaster, parallelCamera, renderViewWithDepth } from "../model3d/render.ts";
import { boundsOf, clips, posedPrimitives, samplePose } from "../model3d/scene.ts";
import type { Pose } from "../model3d/scene.ts";
import { checkLikeness, frameGrid, sha256 } from "../request.ts";
import { canonicalJson } from "../runs/plan.ts";
import { resolveStyle } from "../style.ts";
import { pixelHash } from "../transform/run.ts";
import type {
  AssetSpec,
  EditableSource,
  Point,
  Reason,
  Provenance,
  Size,
  TargetProfile,
} from "../types.ts";

/** The route a render records: the parallel-projection renderer, no model call. */
export const RENDER_ROUTE = "render:parallel";
const DEFAULT_LIGHT = { direction: [-1, 1, 1] as [number, number, number], ambient: 0.35 };
/** Samples per pixel edge for antialiased styles. */
const SUPERSAMPLE = 4;
/** Tolerance when comparing a projected outline with the frame edge, in pixels. */
const EPSILON = 1e-6;

export interface RenderSpriteOptions {
  model: string;
  spec: string;
  profile: string;
  runsDir: string;
  digitalSourceType?: DigitalSourceType;
  /** The loaded kinds; the spec's kind must declare `frames` single or strip. */
  traits: KindTraits;
  now?: () => Date;
}

export interface RenderedSprite {
  run: RunRecord;
  runDir: string;
  candidate: StagedCandidate;
  editableSource: EditableSource;
  groundPoint: Point;
}

export interface RenderFramesOptions {
  spec: AssetSpec;
  profile: TargetProfile;
  /** The model's bytes and the path it is named by in messages and provenance. */
  bytes: Uint8Array;
  path: string;
  traits: KindTraits;
  /** Turns the profile camera's yaw by this many degrees (a facing's render yaw). */
  yawOffsetDeg?: number;
  /** The clip to render, over the spec's `animationFamily`. */
  clip?: string;
}

/** Validate texture sources even when a primitive lacks UVs or is outside the camera. */
export function parseSpriteGlb(bytes: Uint8Array): Glb {
  const glb = parseGlb(bytes, []);
  const { textures, images } = glb.json;
  for (const texture of textures ?? []) {
    const extensions = texture.extensions as Record<string, { source?: number }> | undefined;
    for (const [extension, value] of Object.entries(extensions ?? {})) {
      const source = value?.source;
      if (source !== undefined) {
        throw new InputError(
          `render-sprite cannot decode image ${source} (${images?.[source]?.name ?? images?.[source]?.uri ?? extension}) using ${extension}`,
        );
      }
    }
    const source = texture.source;
    if (source === undefined) throw new InputError("render-sprite needs a texture source image");
    const image = images?.[source];
    const mime = image?.mimeType;
    if ((mime && mime !== "image/png" && mime !== "image/jpeg") || !imageRaster(glb, source)) {
      throw new InputError(
        `render-sprite cannot decode image ${source} (${image?.name ?? image?.uri ?? "embedded"}, ${mime ?? "unknown type"}). Embed a PNG or JPEG.`,
      );
    }
  }
  return glb;
}

function renderFailures(json: GltfDocument): Reason[] {
  const failures: Reason[] = [];
  function unsupported(feature: string) {
    failures.push({
      check: "render",
      passed: false,
      reason: `render-sprite does not draw ${feature}`,
      source: "deterministic",
    });
  }
  if (json.materials?.some((m) => m.alphaMode === "BLEND")) unsupported("alphaMode: BLEND");
  const transform = "KHR_texture_transform";
  function transformed(info: unknown) {
    return (
      (info as { extensions?: Record<string, unknown> } | undefined)?.extensions?.[transform] !==
      undefined
    );
  }
  if (
    json.extensionsUsed?.includes(transform) ||
    json.materials?.some(
      (m) =>
        Object.values(m).some(transformed) ||
        Object.values(m.pbrMetallicRoughness ?? {}).some(transformed),
    )
  )
    unsupported(transform);
  if (json.animations?.some((a) => a.channels.some((c) => c.target.path === "weights")))
    unsupported("animated morph weights");
  return failures;
}

export interface RenderedFrames {
  failures: Reason[];
  strip: Raster;
  count: number;
  frame: Size;
  durationMs: number | undefined;
  groundPoint: Point;
  camera: NonNullable<TargetProfile["camera"]> & {
    light: { direction: [number, number, number]; ambient: number };
  };
  clipName: string | undefined;
  modelSha: string;
  editableSource: EditableSource;
  style: ReturnType<typeof resolveStyle>;
  bounds: NonNullable<ReturnType<typeof stripBounds>>;
}

/** Renders the model's still or clip at the profile's camera into a strip, with nothing written. */
export async function renderFrames(options: RenderFramesOptions): Promise<RenderedFrames> {
  const spec = { value: options.spec };
  const profile = { value: options.profile };
  const declaredCamera = profile.value.camera;
  if (!declaredCamera)
    throw new InputError(
      `target profile declares no camera; render-sprite draws at the profile's camera`,
    );
  const camera = {
    ...declaredCamera,
    ...(options.yawOffsetDeg !== undefined && {
      yawDeg: (((declaredCamera.yawDeg + options.yawOffsetDeg) % 360) + 360) % 360,
    }),
    light: declaredCamera.light ?? DEFAULT_LIGHT,
  };
  const trait = framesOf(spec.value.kind, options.traits);
  checkLikeness(spec.value, trait !== "strip");
  if (trait === undefined)
    throw new InputError(
      `render-sprite needs a spec of a still or strip kind; "${spec.value.kind}" declares neither`,
    );
  const { bytes } = options;
  const modelSha = sha256(bytes);
  assertGlbPath(options.path);
  const glb = parseSpriteGlb(bytes);
  const style = resolveStyle(profile.value.style);

  const rest = posedPrimitives(glb);
  const restBounds = boundsOf(rest);
  if (!restBounds) throw new InputError(`${options.path} has no geometry`);
  const ground: [number, number, number] = [
    (restBounds.min[0] + restBounds.max[0]) / 2,
    restBounds.min[1],
    (restBounds.min[2] + restBounds.max[2]) / 2,
  ];

  let clipName: string | undefined;
  let count = 1;
  let poses: Array<Pose | undefined> = [undefined];
  let durationMs = frameGrid(spec.value, profile.value, 1).durationMs;
  if (trait === "strip") {
    const family = options.clip ?? spec.value.animationFamily;
    if (family === undefined)
      throw new InputError("render-sprite needs a strip spec with an animationFamily");
    const all = clips(glb);
    const clip = all.find((c) => c.name === family);
    if (!clip)
      throw new InputError(
        `${options.path} has no clip named "${family}"${options.clip === undefined ? " (the spec's animationFamily)" : ""}; its clips are ${all.map((c) => `"${c.name}"`).join(", ") || "none"}`,
      );
    clipName = clip.name;
    const wanted =
      spec.value.frames?.count ??
      (durationMs === undefined
        ? undefined
        : Math.max(1, Math.round((clip.durationS * 1000) / durationMs)));
    if (wanted === undefined)
      throw new InputError(
        "render-sprite needs a frame count: set the spec's frames.count or a frames.durationMs",
      );
    count = frameGrid(spec.value, profile.value, wanted).count;
    poses = Array.from({ length: count }, (_, i) =>
      samplePose(glb, clip.index, (i * clip.durationS) / count),
    );
    durationMs ??= Math.round((clip.durationS * 1000) / count);
  }
  const { frame } = frameGrid(spec.value, profile.value, count);
  const { width, height } = frame;

  // Where every frame's vertices fall relative to the ground point, which the pinned camera puts at [0, 0].
  const relative = parallelCamera({
    sizePx: 1,
    yawDeg: camera.yawDeg,
    elevationDeg: camera.elevationDeg,
    pixelsPerUnit: camera.pixelsPerUnit,
    pin: ground,
    at: [0, 0],
  });
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pose of poses) {
    for (const prim of posedPrimitives(glb, pose)) {
      for (let i = 0; i < prim.positions.length; i += 3) {
        const [px, py] = relative.project(
          prim.positions[i] as number,
          prim.positions[i + 1] as number,
          prim.positions[i + 2] as number,
        );
        minX = Math.min(minX, px);
        maxX = Math.max(maxX, px);
        minY = Math.min(minY, py);
        maxY = Math.max(maxY, py);
      }
    }
  }
  // The ground point sits on the horizontal centre and the bottom edge of its pixel, so a base on
  // the ground plane ends on a pixel boundary.
  const anchor = spec.value.anchor as unknown;
  if (
    anchor !== undefined &&
    !(
      typeof anchor === "object" &&
      anchor !== null &&
      Number.isSafeInteger((anchor as Point).x) &&
      Number.isSafeInteger((anchor as Point).y)
    )
  ) {
    throw new InputError(
      `the spec's anchor must be a pixel, {"x": <integer>, "y": <integer>}; got ${JSON.stringify(anchor)}`,
    );
  }
  const groundPoint: Point = spec.value.anchor ?? {
    x: Math.round(width / 2 - 0.5 - (minX + maxX) / 2),
    y: Math.round(height / 2 - 1 - (minY + maxY) / 2),
  };
  const left = groundPoint.x + 0.5 + minX;
  const right = groundPoint.x + 0.5 + maxX;
  const top = groundPoint.y + 1 + minY;
  const bottom = groundPoint.y + 1 + maxY;
  if (left < -EPSILON || top < -EPSILON || right > width + EPSILON || bottom > height + EPSILON) {
    const needW = Math.ceil(maxX - minX - EPSILON);
    const needH = Math.ceil(maxY - minY - EPSILON);
    throw new InputError(
      `${options.path} does not fit a ${width}x${height} frame at ${camera.pixelsPerUnit} pixels per unit with its ground point at ${groundPoint.x},${groundPoint.y}; its outline needs ${needW}x${needH}`,
    );
  }

  const ss = style.edges === "crisp" ? 1 : SUPERSAMPLE;
  const light = camera.light;
  const images = poses.map((pose) => {
    const { raster, depth } = renderViewWithDepth(glb, {
      sizePx: Math.max(width, height) * ss,
      yawDeg: camera.yawDeg,
      framing: restBounds,
      ...(pose && { pose }),
      camera: parallelCamera({
        sizePx: Math.max(width, height) * ss,
        yawDeg: camera.yawDeg,
        elevationDeg: camera.elevationDeg,
        pixelsPerUnit: camera.pixelsPerUnit * ss,
        pin: ground,
        at: [(groundPoint.x + 0.5) * ss, (groundPoint.y + 1) * ss],
      }),
      lighting: {
        ambient: light.ambient,
        key: 1 - light.ambient,
        keyDirection: light.direction,
        exposure: 1,
      },
    });
    const cropped = createRaster(width * ss, height * ss);
    for (let y = 0; y < cropped.height; y++) {
      for (let x = 0; x < cropped.width; x++) {
        if (!Number.isFinite(depth[y * raster.width + x])) continue;
        const from = (y * raster.width + x) * 4;
        const to = (y * cropped.width + x) * 4;
        cropped.data.set(raster.data.subarray(from, from + 3), to);
        cropped.data[to + 3] = 255;
      }
    }
    const sized =
      ss > 1
        ? resampleTo(cropped, 1 / ss, { x: 0, y: 0 }, { width, height }, "antialiased")
        : cropped;
    return applyStyle(sized, style);
  });
  const strip = joinStrip(images);
  const bounds = stripBounds(strip, { width, height }, count, style.alpha.threshold);
  if (!bounds) throw new InputError(`${options.path} has no visible pixel at the profile's camera`);

  const frames = Array.from({ length: count }, (_, i) => i);
  const editableSource: EditableSource = {
    path: await realpath(options.path),
    sha256: modelSha,
    format: "glb",
    ...(noteRead(resolve(options.path), options.path, bytes) && { use: "local" as const }),
    ...(clipName !== undefined && { tag: clipName }),
    frames,
    durationsMs: frames.map(() => durationMs ?? 0),
  };
  return {
    failures: renderFailures(glb.json),
    strip,
    count,
    frame,
    durationMs,
    groundPoint,
    camera,
    clipName,
    modelSha,
    editableSource,
    style,
    bounds,
  };
}

/** Only an explicit declaration supplies evidence about who made the model. */
export function modelSource(bytes: Uint8Array, declared?: DigitalSourceType) {
  const declaration = declared === undefined ? undefined : sourceDeclaration(declared, declarer());
  const digitalSourceType =
    declaration?.value ??
    readDigitalSourceType(bytes, "model/gltf-binary") ??
    DIGITAL_SOURCE_TYPES.undeclared;
  return { digitalSourceType, declaration };
}

export async function renderSprite(options: RenderSpriteOptions): Promise<RenderedSprite> {
  const now = (options.now ?? (() => new Date()))();
  const spec = await readJson<AssetSpec>(options.spec);
  if (spec.value.paintedWords !== undefined)
    throw new InputError("Use stage to check paintedWords on delivered stills");
  const profile = await loadProfile(options.profile);
  if (!profile.value.camera)
    throw new InputError(
      `target profile ${options.profile} declares no camera; render-sprite draws at the profile's camera`,
    );
  const bytes = await readBytes(options.model, "model");
  const rendered = await renderFrames({
    spec: spec.value,
    profile: profile.value,
    bytes,
    path: options.model,
    traits: options.traits,
  });
  const {
    strip,
    count,
    durationMs,
    groundPoint,
    camera,
    clipName,
    modelSha,
    editableSource,
    style,
    bounds,
  } = rendered;
  const { width, height } = rendered.frame;

  const { digitalSourceType, declaration } = modelSource(bytes, options.digitalSourceType);
  const png = embedDigitalSourceType(encodePng(strip), "image/png", digitalSourceType);

  const runId = `r-${createHash("sha256")
    .update(
      canonicalJson({
        model: modelSha,
        spec: spec.value,
        profile: profile.value,
        digitalSourceType,
      }),
    )
    .digest("hex")
    .slice(0, 16)}`;
  const runDir = resolve(options.runsDir, runId);
  await mkdir(runDir, { recursive: true });

  const fieldFrames = {
    count,
    width,
    height,
    ...(durationMs !== undefined && { durationMs }),
  };
  const at = now.toISOString();
  const provenance: Provenance = {
    digitalSourceType,
    ...(declaration && { sourceDeclaration: declaration }),
    generator: "assetgrove-render",
    route: RENDER_ROUTE,
    models: [],
    prompt: `Rendered from the model ${basename(options.model)} at the profile's camera; no model call.`,
    parameters: {
      frame: { width, height },
      frameCount: count,
      anchor: groundPoint,
      groundPoint,
      camera,
      ...(clipName !== undefined && { clip: clipName }),
      style,
    },
    requestIds: [],
    referenceHashes: [],
    bibleVersion: "none",
    ...licenseFields(profile.value, []),
    providerTerms: [],
    startedAt: at,
    finishedAt: at,
    costUsd: 0,
    calls: [],
    editableSource,
    steps: [metadataStep(digitalSourceType, [pixelHash(strip)])],
  };
  const candidate: StagedCandidate = {
    id: "c1",
    file: "c1.png",
    mediaType: "image/png",
    extension: "png",
    sha256: sha256(png),
    reasons: rendered.failures.length
      ? rendered.failures
      : [
          {
            check: "render",
            passed: true,
            reason: `rendered ${count} frame${count === 1 ? "" : "s"} of ${basename(options.model)} at the profile's camera`,
            source: "deterministic",
          },
        ],
    fields: { frames: fieldFrames, anchor: groundPoint, groundPoint, bounds },
    provenance,
  };
  const run: RunRecord = {
    runId,
    runDir,
    createdAt: at,
    spec: spec.value,
    specDir: spec.dir,
    profile: profile.value,
    bibleVersion: "none",
    capUsd: 0,
    estimateUsd: 0,
    spentUsd: 0,
    requested: 1,
    candidates: [candidate],
    filtered: 0,
    errors: [],
  };
  await writeFile(join(runDir, candidate.file), png);
  await writeRun(runDir, run);
  return { run, runDir, candidate, editableSource, groundPoint };
}
