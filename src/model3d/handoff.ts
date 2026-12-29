/**
 * The target-declared shape of a 3D hand-off (docs/characters-3d.md, "Hand-off
 * shape"): how `output.clips` reaches the manifest, and whether look-dev's side images are written
 * beside the `.glb` or embedded in it. Without a declaration both go as produced.
 */
import { InputError } from "../errors.ts";
import type { TargetWrite } from "../handoff.ts";
import type { TargetProfile } from "../types.ts";
import { GLB_MEDIA_TYPE, parseGlb, writeGlb } from "./glb.ts";
import type { Glb } from "./glb.ts";
import { compressGlb, compressionSettings, compresses, uncompressedGlb } from "./compress.ts";
import type { CompressionRecord, ModelCompression } from "./compress.ts";
import { appendBufferView } from "./lookdev/edit.ts";
import { validatorCheck } from "./qa.ts";
import { boundsOf, clips, imageName, measure, posedPrimitives } from "./scene.ts";

export const SIDE_IMAGE_MODES = ["beside", "embedded"] as const;
export type SideImageMode = (typeof SIDE_IMAGE_MODES)[number];

export const LOD_PACKAGINGS = ["embedded", "files"] as const;
export type LodPackaging = (typeof LOD_PACKAGINGS)[number];

/** The profile's `model3d.handoff` section. */
export interface Model3dHandoffProfile {
  /**
   * The fields each manifest clip carries: manifest field name → Assetgrove's clip field. A clip
   * field not named is left out; a named field a clip lacks is left out of that clip.
   */
  clipFields?: Record<string, string>;
  /** `beside` (default): side images are files next to the `.glb`. `embedded`: inside it. */
  sideImages?: SideImageMode;
  /** `embedded` (default): the detail levels are in the `.glb`. `files`: one `.glb` per level. */
  lods?: LodPackaging;
  /** Geometry compressed with `EXT_meshopt_compression`, losslessly; `false` by default. */
  meshopt?: boolean;
  /** Textures a material uses encoded as KTX2: `true` for the defaults, or the settings. */
  ktx2?: boolean | { mode?: "uastc" | "etc1s"; mipmaps?: boolean; maxRmse?: number };
}

export interface ResolvedHandoff {
  clipFields?: Record<string, string>;
  sideImages: SideImageMode;
  lods?: LodPackaging;
  compression: ModelCompression;
}

const FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The profile's `model3d.handoff` with defaults; throws an InputError naming what is wrong. */
export function handoffSettings(profile: TargetProfile): ResolvedHandoff {
  const section: unknown = profile.model3d?.handoff;
  if (section === undefined) return { sideImages: "beside", compression: { meshopt: false } };
  if (section === null || typeof section !== "object" || Array.isArray(section)) {
    throw new InputError("model3d.handoff must be an object");
  }
  // Only Assetgrove's own fields are read and checked. Any other field is the target's own note
  // (a game may describe its container here, for example) and is left alone,
  // as the rest of the profile's model3d section is.
  const {
    clipFields,
    sideImages = "beside",
    lods,
    meshopt,
    ktx2,
  } = section as Record<string, unknown>;
  if (!SIDE_IMAGE_MODES.includes(sideImages as SideImageMode)) {
    throw new InputError(`model3d.handoff.sideImages must be ${SIDE_IMAGE_MODES.join(" or ")}`);
  }
  if (lods !== undefined && !LOD_PACKAGINGS.includes(lods as LodPackaging)) {
    throw new InputError(`model3d.handoff.lods must be ${LOD_PACKAGINGS.join(" or ")}`);
  }
  const base = {
    sideImages: sideImages as SideImageMode,
    ...(lods !== undefined && { lods: lods as LodPackaging }),
    compression: compressionSettings(meshopt, ktx2),
  };
  if (clipFields === undefined) return base;
  if (clipFields === null || typeof clipFields !== "object" || Array.isArray(clipFields)) {
    throw new InputError("model3d.handoff.clipFields must map manifest field names to clip fields");
  }
  const entries = Object.entries(clipFields);
  if (entries.length === 0) throw new InputError("model3d.handoff.clipFields is empty");
  for (const [name, from] of entries) {
    if (!FIELD.test(name) || typeof from !== "string" || !FIELD.test(from)) {
      throw new InputError(
        `model3d.handoff.clipFields.${name} must map a field name to a clip field name`,
      );
    }
  }
  return {
    clipFields: Object.fromEntries(entries) as Record<string, string>,
    ...base,
  };
}

/** One 3D output on its way to the target, as `pick` reads it from the run. */
export interface ModelHandoff {
  bytes: Uint8Array;
  fields: Record<string, unknown>;
  sidecars: NonNullable<TargetWrite["output"]["sidecars"]>;
}

/** Each clip with the declared fields, under the declared names, in the declared order. */
function shapeClips(clipList: unknown, fields: Record<string, string>): unknown {
  if (!Array.isArray(clipList)) return clipList;
  return clipList.map((clip: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(fields).flatMap(([name, from]) =>
        clip[from] === undefined ? [] : [[name, clip[from]]],
      ),
    ),
  );
}

/** Embeds every side image `bytes` references by `uri`, from `byName`; returns the new bytes. */
function embedInto(bytes: Uint8Array, byName: Map<string, ModelHandoff["sidecars"][number]>) {
  const glb = parseGlb(bytes);
  for (const image of glb.json.images ?? []) {
    if (image.uri === undefined || image.uri.startsWith("data:")) continue;
    const name = imageName(image.uri);
    const sidecar = name === undefined ? undefined : byName.get(name);
    if (!sidecar) {
      throw new InputError(`the model's image "${image.uri}" is not one of its side files`);
    }
    image.bufferView = appendBufferView(glb, sidecar.bytes);
    image.mimeType = sidecar.mediaType;
    delete image.uri;
  }
  const extras = glb.json.asset.extras as
    | { lookdev?: { images?: Record<string, Record<string, unknown>> } }
    | undefined;
  for (const entry of Object.values(extras?.lookdev?.images ?? {})) delete entry["uri"];
  return writeGlb(glb);
}

/**
 * Embeds every side image the `.glb` references by `uri` into its binary chunk, and drops every
 * side file: the ones it references are now inside it, and the others (the base colour) already
 * were. `asset.extras.lookdev.images` keeps each field's image index, without the `uri`. The
 * chain's other `.glb` files (detail levels and tiers) are kept beside it, each
 * with its own side images embedded the same way.
 */
function embedSideImages(output: ModelHandoff): ModelHandoff {
  const byName = new Map(output.sidecars.map((s) => [s.name, s]));
  const models = output.sidecars
    .filter((s) => s.mediaType === GLB_MEDIA_TYPE)
    .map((s) => ({ ...s, bytes: embedInto(s.bytes, byName) }));
  return { bytes: embedInto(output.bytes, byName), fields: output.fields, sidecars: models };
}

/**
 * Each clip's `durationMs` as the file has it: the last key time of its animation, in
 * milliseconds, unrounded, so a target that measures the `.glb` finds the manifest's value.
 */
function measuredDurations(glb: Glb, clipList: unknown): unknown {
  if (!Array.isArray(clipList)) return clipList;
  const measured = new Map(clips(glb).map((c) => [c.name, c.durationS * 1000]));
  return clipList.map((clip: Record<string, unknown>) => {
    const durationMs = measured.get(clip["name"] as string);
    return durationMs === undefined || clip["durationMs"] === undefined
      ? clip
      : { ...clip, durationMs };
  });
}

/**
 * The output as the target declares it (see `handoffSettings`). Every clip's `durationMs` and the
 * `bounds` are measured on the file handed off, unrounded (the rest-pose bounds, as at staging);
 * nothing else changes without a declaration. A compressed input (an adopted edit of a compressed
 * hand-off) is shaped as it decodes, and the files are compressed last, as declared.
 */
export async function shapeModelHandoff(
  profile: TargetProfile,
  output: ModelHandoff,
  preserveSource = false,
): Promise<ModelHandoff> {
  const settings = handoffSettings(profile);
  const decoded: ModelHandoff = {
    bytes: await uncompressedGlb(output.bytes),
    fields: output.fields,
    sidecars: await Promise.all(
      output.sidecars.map(async (s) =>
        s.mediaType === GLB_MEDIA_TYPE ? { ...s, bytes: await uncompressedGlb(s.bytes) } : s,
      ),
    ),
  };
  const shaped =
    settings.sideImages === "embedded" &&
    decoded.sidecars.some((s) => s.mediaType !== GLB_MEDIA_TYPE)
      ? embedSideImages(decoded)
      : decoded;
  const glb = parseGlb(shaped.bytes);
  const fields = { ...shaped.fields };
  if (fields["bounds"] !== undefined) {
    const bounds = boundsOf(posedPrimitives(glb));
    if (bounds) fields["bounds"] = { min: [...bounds.min], max: [...bounds.max] };
  }
  if (fields["clips"] !== undefined) {
    // Supplied clips were measured in animation order. Names need not be unique.
    const measured = preserveSource ? fields["clips"] : measuredDurations(glb, fields["clips"]);
    fields["clips"] =
      settings.clipFields === undefined ? measured : shapeClips(measured, settings.clipFields);
  }
  // For a supplied model the decoded scene is for measurement only, even with a compression profile.
  if (preserveSource) return { ...output, fields };
  if (!compresses(settings.compression)) return { ...shaped, fields };
  return compressHandoff({ ...shaped, fields }, settings.compression);
}

/**
 * Compresses the `.glb` and every `.glb` of its chain. Each compressed file must pass the Khronos
 * validator and measure as the file it was made from (triangles, texture size, materials, bones,
 * levels, bounds), else the hand-off is refused (exit 2) before anything is written.
 * `output.compression` records what was done to the main file.
 */
async function compressHandoff(
  output: ModelHandoff,
  settings: ModelCompression,
): Promise<ModelHandoff> {
  const beside = Object.fromEntries(
    output.sidecars.filter((s) => s.mediaType !== GLB_MEDIA_TYPE).map((s) => [s.name, s.bytes]),
  );
  const main = await compressChecked("the model", output.bytes, settings, beside);
  const sidecars = await Promise.all(
    output.sidecars.map(async (s) =>
      s.mediaType === GLB_MEDIA_TYPE
        ? { ...s, bytes: (await compressChecked(s.name, s.bytes, settings, beside)).bytes }
        : s,
    ),
  );
  return {
    bytes: main.bytes,
    fields: { ...output.fields, compression: main.record },
    sidecars,
  };
}

async function compressChecked(
  name: string,
  bytes: Uint8Array,
  settings: ModelCompression,
  beside: Record<string, Uint8Array>,
): Promise<{ bytes: Uint8Array; record: CompressionRecord }> {
  const made = await compressGlb(name, bytes, settings);
  const validator = await validatorCheck(made.bytes, beside);
  if (!validator.passed) {
    throw new InputError(`refused: ${name} compressed fails the validator: ${validator.reason}`);
  }
  const before = measure({ ...parseGlb(bytes), resources: beside });
  const after = measure({ ...parseGlb(await uncompressedGlb(made.bytes)), resources: beside });
  const differ = (Object.keys(before) as Array<keyof typeof before>).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
  if (differ.length > 0) {
    throw new InputError(
      `refused: ${name} compressed does not measure as the uncompressed file: ${differ
        .map((key) => `${key} ${JSON.stringify(after[key])}, was ${JSON.stringify(before[key])}`)
        .join("; ")}`,
    );
  }
  return made;
}
