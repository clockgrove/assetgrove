/**
 * Stages a file the developer already has as a run's one candidate, with no model call: an editable
 * artwork file (Aseprite) rendered as a strip, with the source's path and hash recorded in
 * provenance so `pick` writes the lineage, a finished grid staged as a strip, a still image
 * taken as drawn (src/source/still.ts), a sound made its kind's master (src/source/sound.ts),
 * or a 3D model staged unchanged.
 */
import { declarer } from "../machine-identity.ts";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { splitStrip } from "../animation/strip.ts";
import { keyIndexes, renderComparison } from "../contact.ts";
import { SOURCE_PREVIEW } from "../previews.ts";
import { InputError } from "../errors.ts";
import { frameSize, framesOf } from "../frames.ts";
import type { KindTraits } from "../frames.ts";
import { readSourceImage, splitImageArg } from "../image/region.ts";
import { createRaster, decodeImage, encodePng, stripBounds } from "../image/raster.ts";
import { checkStripSize } from "../image/size.ts";
import { alphaThreshold } from "../style.ts";
import type { Raster } from "../image/raster.ts";
import { readBytes, readJson, loadProfile } from "../inputs.ts";
import { noteRead, suffixSource } from "../local-use.ts";
import { licenseFields } from "../license.ts";
import type { RunRecord, StagedCandidate } from "../loop.ts";
import {
  DIGITAL_SOURCE_TYPES,
  requireDeclared,
  embedDigitalSourceType,
  metadataStep,
  readDigitalSourceType,
  sourceDeclaration,
} from "../metadata.ts";
import type { DigitalSourceType } from "../metadata.ts";
import { GLB_MEDIA_TYPE } from "../model3d/glb.ts";
import { CHARACTER_3D_KIND, PROP_3D_KIND } from "../model3d/profile.ts";
import { checkSourceModel } from "../provenance-binding.ts";
import { checkLikeness, sha256, sniffMediaType } from "../request.ts";
import { canonicalJson } from "../runs/plan.ts";
import { pixelHash } from "../transform/run.ts";
import { originOf, type OriginRecord } from "../origin.ts";
import type { ApprovalGate } from "../approvals.ts";
import type {
  AssetSpec,
  EditableSource,
  Point,
  Provenance,
  SourceRegion,
  TargetProfile,
} from "../types.ts";
import { readAseprite } from "./aseprite.ts";
import { prepareGroup } from "./group.ts";
import { stageModel } from "./model.ts";
import { isSoundKind, soundType, stageSound } from "./sound.ts";
import { inspectStill, inspectStrip } from "./inspect.ts";
import { stageGrid } from "./grid.ts";
import { stageStill } from "./still.ts";

export interface StageSourceOptions {
  source: string;
  spec: string | AssetSpec;
  profile: string;
  runsDir: string;
  digitalSourceType?: DigitalSourceType;
  /** The file's declared origin (`--origin`), recorded in provenance as `import` records it. */
  origin?: OriginRecord;
  /** The loaded kinds; the spec's kind must be a strip, single-frame, audio or 3D kind. */
  traits: KindTraits;
  /** The gate and project an Ogg or M4A sound's FFmpeg decode is approved through. */
  run?: { gate: ApprovalGate; projectDir: string };
  now?: () => Date;
}

export interface PreparedSource {
  files: { name: string; bytes: Uint8Array }[];
  run: RunRecord;
  runDir: string;
  candidate: StagedCandidate;
  /** The Aseprite file a strip was rendered from; absent for a still. */
  editableSource?: EditableSource;
}

/** What a reader made of the file: the candidate's media, reasons, fields and provenance parts. */
export interface StagedMedia {
  bytes: Uint8Array;
  mediaType: string;
  extension: string;
  reasons: StagedCandidate["reasons"];
  fields: Record<string, unknown>;
  provenance: Pick<Provenance, "generator" | "route" | "prompt" | "parameters" | "steps"> &
    Partial<Pick<Provenance, "editableSource" | "sourceFile">>;
}

/** The input a reader gets: the file's bytes, the spec and profile, and the declared source type. */
export interface SourceInput {
  path: string;
  bytes: Uint8Array;
  spec: AssetSpec;
  profile: TargetProfile;
  digitalSourceType: DigitalSourceType;
  /** The region of the file `bytes` crops, when `--source` names one. */
  region?: SourceRegion;
  /** Set when the source read found a local mark. */
  local?: boolean;
}

/** The file's own source type; a file too broken to read it from is bad input, named. */
function embeddedSourceType(
  bytes: Uint8Array,
  path: string,
  mediaType?: string,
): DigitalSourceType | undefined {
  try {
    return readDigitalSourceType(bytes, mediaType ?? soundType(bytes) ?? sniffMediaType(bytes));
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(`${basename(path)} could not be read: ${(error as Error).message}`, {
      cause: error,
    });
  }
}

export async function prepareSource(options: StageSourceOptions): Promise<PreparedSource> {
  const spec =
    typeof options.spec === "string"
      ? await readJson<AssetSpec>(options.spec)
      : { value: options.spec, dir: process.cwd() };
  if (
    typeof spec.value?.assetId !== "string" ||
    !spec.value.assetId.trim() ||
    typeof spec.value.kind !== "string" ||
    !spec.value.kind.trim()
  )
    throw new InputError("stage-source needs a spec with a kind and an assetId");
  if (spec.value.paintedWords !== undefined)
    throw new InputError("Use stage to check paintedWords on delivered stills");
  const model = spec.value.kind === CHARACTER_3D_KIND || spec.value.kind === PROP_3D_KIND;
  const sound = isSoundKind(spec.value.kind);
  const frames = framesOf(spec.value.kind, options.traits);
  checkLikeness(spec.value, frames !== "strip");
  if (
    !model &&
    !sound &&
    (frames === undefined ||
      (frames === "strip" &&
        (typeof spec.value.animationFamily !== "string" || !spec.value.animationFamily.trim())))
  )
    throw new InputError(
      "stage-source needs a spec of a strip kind (such as sprite-strip) with an assetId and an animationFamily, of a single-frame kind (such as still), of an audio kind (sfx, ambience or music), or of a 3D kind (character-3d or prop-3d)",
    );
  const { value: profile, dir: profileDir } = await loadProfile(options.profile);
  let path = options.source;
  let bytes: Uint8Array;
  let region: SourceRegion | undefined;
  let local: boolean;
  if (frames === "single" && !sound && !model) {
    const image = await readSourceImage(options.source, "--source", process.cwd(), {
      inspect: inspectStill,
    });
    ({ path, bytes, region } = image);
    local = image.local !== undefined;
  } else {
    const split = splitImageArg(options.source, "--source");
    if (split.selector !== undefined || split.mask !== undefined)
      throw new InputError("--source takes a region or mask only for an image kind");
    path = split.path;
    bytes = await readBytes(path, "source");
    const suffix = split.use === "local" ? suffixSource("--source") : undefined;
    local = noteRead(resolve(path), path, bytes, suffix) !== undefined;
  }
  // A crop carries no metadata: the embedded source type is the whole file's.
  const whole = region === undefined ? bytes : await readBytes(path, "source");
  const declaration =
    options.digitalSourceType === undefined
      ? undefined
      : sourceDeclaration(options.digitalSourceType, declarer());
  const mediaType = sniffMediaType(whole);
  const grid = frames === "strip" && (mediaType === "image/png" || mediaType === "image/webp");
  // An image, sound or model that carries its own source type keeps it; an .aseprite file embeds none.
  const group =
    spec.value.kind === "sfx" && "voiceGroup" in spec.value
      ? await prepareGroup(spec.value, path, bytes, spec.dir, profile)
      : undefined;
  local ||= group?.local === true;
  const origin = group ? group.origin : options.origin;
  const digitalSourceType =
    group?.digitalSourceType ??
    (frames === "single" || grid || sound || model
      ? embeddedSourceType(whole, path, model ? GLB_MEDIA_TYPE : undefined)
      : undefined) ??
    declaration?.value ??
    DIGITAL_SOURCE_TYPES.undeclared;
  requireDeclared(digitalSourceType);
  const sourceProvenance = {
    ...(origin !== undefined && { origin }),
    digitalSourceType,
    ...(!group && declaration && { sourceDeclaration: declaration }),
  };
  if (originOf(sourceProvenance).kind === "unknown")
    throw new InputError("the source has no known origin: supply --origin");
  const input: SourceInput = {
    path,
    bytes,
    ...(region !== undefined && { region }),
    ...(local && { local }),
    spec: spec.value,
    profile,
    digitalSourceType,
  };
  const stagedModel = model ? await stageModel(input, profileDir) : undefined;
  const media =
    stagedModel ??
    (sound
      ? await stageSound(input, options.run, group)
      : grid
        ? await stageGrid(input, mediaType)
        : frames === "strip"
          ? await renderAseprite(input)
          : await stageStill(input));

  const runId = `r-${createHash("sha256")
    .update(
      canonicalJson({
        source: sha256(bytes),
        ...(group && { takes: group.takes }),
        spec: spec.value,
        profile,
        digitalSourceType,
        ...(origin !== undefined && { origin }),
      }),
    )
    .digest("hex")
    .slice(0, 16)}`;
  const runDir = resolve(options.runsDir, runId);
  const at = (options.now ?? (() => new Date()))().toISOString();
  const { generator, route, prompt, parameters, steps, ...recorded } = media.provenance;
  const provenance: Provenance = {
    ...sourceProvenance,
    generator,
    route,
    models: group?.models ?? [],
    prompt,
    parameters,
    requestIds: group?.requestIds ?? [],
    referenceHashes: group?.takes.map((t) => t.sha256) ?? [],
    bibleVersion: "none",
    ...licenseFields(profile, group?.calls ?? []),
    providerTerms: group?.providerTerms ?? [],
    startedAt: at,
    finishedAt: at,
    costUsd: 0,
    calls: group?.calls ?? [],
    ...(group?.modelMadeOutsideAssetgrove && {
      modelMadeOutsideAssetgrove: group.modelMadeOutsideAssetgrove,
    }),
    ...recorded,
    ...(steps !== undefined && { steps }),
  };
  const candidate: StagedCandidate = {
    id: "c1",
    file: `c1.${media.extension}`,
    mediaType: media.mediaType,
    extension: media.extension,
    sha256: sha256(media.bytes),
    reasons: media.reasons,
    fields: media.fields,
    provenance: model
      ? checkSourceModel({ path, bytes, mediaType: media.mediaType }, provenance)
      : provenance,
  };
  const run: RunRecord = {
    runId,
    runDir,
    createdAt: at,
    spec: spec.value,
    specDir: spec.dir,
    ...(model && { profileDir }),
    profile,
    bibleVersion: "none",
    capUsd: 0,
    estimateUsd: 0,
    spentUsd: 0,
    requested: 1,
    candidates: [candidate],
    filtered: 0,
    errors: [],
  };
  const files = [{ name: candidate.file, bytes: media.bytes }];
  if (stagedModel) {
    candidate.artifacts = stagedModel.renders.map(({ name }) => name);
    files.push(...stagedModel.renders);
  } else if (!sound) {
    const image = decodeImage(media.bytes);
    const cells = frames === "strip" ? splitStrip(image, frameSize(spec.value, profile)) : [image];
    const images = keyIndexes(cells.length).map((i) => cells[i]!);
    const preview = renderComparison({ number: 1, images }, []);
    files.push({ name: SOURCE_PREVIEW, bytes: encodePng(preview) });
    candidate.artifacts = [SOURCE_PREVIEW];
  }
  return {
    files,
    run,
    runDir,
    candidate,
    ...(media.provenance.editableSource !== undefined && {
      editableSource: media.provenance.editableSource,
    }),
  };
}

/** The frames of the tag named the spec's animationFamily, side by side as a strip. */
async function renderAseprite(input: SourceInput): Promise<StagedMedia> {
  const { bytes, spec, profile } = input;
  const source = input.path;
  const family = spec.animationFamily as string;
  const sourceSha = sha256(bytes);
  inspectStrip(bytes, source);
  const doc = readAseprite(bytes, source);

  let tag: string | undefined;
  let direction;
  let frames: number[];
  if (doc.tags.length === 0) {
    frames = doc.frames.map((_, i) => i);
  } else {
    const found = doc.tags.find((t) => t.name === family);
    if (!found)
      throw new InputError(
        `${source} has no tag named "${family}" (the spec's animationFamily); its tags are ${doc.tags.map((t) => `"${t.name}"`).join(", ")}`,
      );
    tag = found.name;
    direction = found.direction;
    frames = Array.from({ length: found.to - found.from + 1 }, (_, i) => found.from + i);
  }
  const { width, height } = frameSize(spec, profile);
  const stated = spec.frames?.width !== undefined || spec.frames?.height !== undefined;
  if (doc.width !== width || doc.height !== height)
    throw new InputError(
      `${source} is ${doc.width}x${doc.height}; the ${stated ? "spec" : "profile"}'s frames are ${width}x${height}`,
    );
  if (spec.frames?.count !== undefined && spec.frames.count !== frames.length)
    throw new InputError(
      `${source} has ${frames.length} frames in ${tag ?? "the file"}; the spec's frames count is ${spec.frames.count}`,
    );

  checkStripSize(doc, frames.length);
  const strip = createRaster(width * frames.length, height);
  frames.forEach((from, i) => {
    const frame = doc.frames[from] as Raster;
    for (let y = 0; y < height; y++)
      strip.data.set(
        frame.data.subarray(y * width * 4, (y + 1) * width * 4),
        (y * strip.width + i * width) * 4,
      );
  });
  const bounds = stripBounds(
    strip,
    { width, height },
    frames.length,
    alphaThreshold(profile.style),
  );
  if (!bounds) throw new InputError(`${source} has no visible pixel in ${family}`);

  const png = embedDigitalSourceType(encodePng(strip), "image/png", input.digitalSourceType);

  const anchor: Point = spec.anchor ?? { x: Math.floor(width / 2), y: height - 1 };
  const durationMs = spec.frames?.durationMs;
  const durationsMs = frames.map((i) => doc.durationsMs[i] as number);
  if (durationMs === undefined && durationsMs.some((ms) => !(ms > 0)))
    throw new InputError(`${source} needs positive frame times or a spec frames.durationMs`);
  const fieldFrames = {
    count: frames.length,
    width,
    height,
    ...(durationMs !== undefined ? { durationMs } : { durationsMs }),
    ...(direction && { direction }),
  };
  const editableSource: EditableSource = {
    path: await realpath(source),
    sha256: sourceSha,
    format: "aseprite",
    ...(input.local && { use: "local" as const }),
    ...(tag !== undefined && { tag }),
    frames,
    durationsMs,
  };
  return {
    bytes: png,
    mediaType: "image/png",
    extension: "png",
    reasons: [
      {
        check: "source-frames",
        passed: true,
        reason: `the frames were composited from visible layers (${frames.length} from ${basename(source)})`,
        source: "deterministic",
      },
    ],
    fields: { frames: fieldFrames, anchor, bounds },
    provenance: {
      generator: "aseprite",
      route: "source:aseprite",
      prompt: `Rendered from the editable source ${basename(source)}; no model call.`,
      parameters: {
        frame: { width, height },
        frameCount: frames.length,
        anchor,
        ...(tag !== undefined && { tag }),
        sourceFrames: frames,
        ...(direction && { direction }),
      },
      editableSource,
      steps: [metadataStep(input.digitalSourceType, [pixelHash(strip)])],
    },
  };
}
