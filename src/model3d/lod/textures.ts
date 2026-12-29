/**
 * Texture renditions for a quality tier: every image larger than the tier's
 * `textureMaxPx` is area-averaged down to fit, aspect kept, so UVs still land on the same texels.
 * Look-dev's external side maps (groom, tint, eye mask) go the same way, or are dropped from a tier
 * that draws no fur.
 */
import { posix } from "node:path";
import type { SideFile } from "../side-files.ts";
import { sniffMediaType } from "../../request.ts";
import { createRaster, decodeImage, encodePng } from "../../image/raster.ts";
import type { Raster } from "../../image/raster.ts";
import type { Glb } from "../glb.ts";
import { compactBin, replaceImage } from "../lookdev/edit.ts";
import { imageBytes, imageName, imageSize } from "../scene.ts";

/** The size that fits within `maxPx` on its longest edge, aspect kept; unchanged when it fits. */
export function fittedSize(width: number, height: number, maxPx: number) {
  const longest = Math.max(width, height);
  if (longest <= maxPx) return { width, height };
  const scale = maxPx / longest;
  return {
    width: Math.max(1, Math.min(maxPx, Math.round(width * scale))),
    height: Math.max(1, Math.min(maxPx, Math.round(height * scale))),
  };
}

/**
 * Area-averages `src` down to `width` × `height`, each channel on its own (not premultiplied), so
 * a data map (a comb direction, a tint's alpha weight) keeps its encoding where alpha is 0.
 */
export function downsample(src: Raster, width: number, height: number): Raster {
  const out = createRaster(width, height);
  const sx = src.width / width;
  const sy = src.height / height;
  const sums = new Float64Array(4);
  for (let y = 0; y < height; y++) {
    const y0 = y * sy;
    const y1 = y0 + sy;
    for (let x = 0; x < width; x++) {
      const x0 = x * sx;
      const x1 = x0 + sx;
      sums.fill(0);
      let total = 0;
      for (let j = Math.floor(y0); j < Math.min(src.height, Math.ceil(y1)); j++) {
        const wy = Math.min(y1, j + 1) - Math.max(y0, j);
        if (wy <= 0) continue;
        for (let i = Math.floor(x0); i < Math.min(src.width, Math.ceil(x1)); i++) {
          const w = wy * (Math.min(x1, i + 1) - Math.max(x0, i));
          if (w <= 0) continue;
          const at = (j * src.width + i) * 4;
          for (let c = 0; c < 4; c++) sums[c]! += w * src.data[at + c]!;
          total += w;
        }
      }
      const o = (y * width + x) * 4;
      for (let c = 0; c < 4; c++) out.data[o + c] = Math.round(sums[c]! / (total || 1));
    }
  }
  return out;
}

/** An image a tier would have to resize but cannot decode (WebP, or bytes of no known type). */
export class TextureFitError extends Error {
  readonly image: string;
  readonly type: string;
  constructor(image: string, type: string, cause: unknown) {
    super(
      `image ${image} (${type}) cannot be resized: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = "TextureFitError";
    this.image = image;
    this.type = type;
  }
}

/** The image type its leading bytes name, for a reason a person reads. */
export function imageType(bytes: Uint8Array): string {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
    return "PNG";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "JPEG";
  if (bytes.length >= 12 && Buffer.from(bytes.subarray(8, 12)).toString("latin1") === "WEBP") {
    return "WebP";
  }
  return "unrecognised type";
}

type FittedImage = { bytes: Uint8Array; mediaType: string; extension?: ".png" };

/**
 * PNG or JPEG bytes within `maxPx`: the same bytes when they fit, else a downsampled PNG. Bytes
 * over `maxPx` (or unmeasurable) that cannot be decoded throw a `TextureFitError` naming `label`.
 */
function fitImage(bytes: Uint8Array, mediaType: string, maxPx: number, label: string): FittedImage {
  const size = imageSize(bytes);
  if (size && Math.max(size.width, size.height) <= maxPx) return { bytes, mediaType };
  let raster: Raster;
  try {
    raster = decodeImage(bytes);
  } catch (error) {
    throw new TextureFitError(label, imageType(bytes), error);
  }
  const fitted = fittedSize(raster.width, raster.height, maxPx);
  if (fitted.width === raster.width && fitted.height === raster.height) return { bytes, mediaType };
  return {
    bytes: encodePng(downsample(raster, fitted.width, fitted.height)),
    mediaType: "image/png",
    extension: ".png",
  };
}

/** Fits every embedded or inline image in the `.glb` within `maxPx`; returns how many were resized. */
export function fitEmbeddedImages(glb: Glb, maxPx: number): number {
  let resized = 0;
  for (const [index, image] of (glb.json.images ?? []).entries()) {
    if (image.bufferView === undefined && !image.uri?.startsWith("data:")) continue;
    const bytes = imageBytes(glb, index) ?? new Uint8Array();
    const fitted = fitImage(
      bytes,
      image.mimeType ?? sniffMediaType(bytes),
      maxPx,
      `embedded images[${index}]`,
    );
    if (!fitted.extension) continue;
    replaceImage(glb, index, fitted);
    resized++;
  }
  if (resized > 0) compactBin(glb);
  return resized;
}

type LookdevImages = Record<string, { image?: number; uri?: string } & Record<string, unknown>>;

function lookdevImages(glb: Glb): LookdevImages | undefined {
  const extras = glb.json.asset.extras as { lookdev?: { images?: LookdevImages } } | undefined;
  return extras?.lookdev?.images;
}

/**
 * A tier's side images: each external image the `.glb` references by `uri` is fitted within
 * `maxPx` and renamed by `rename`, its `uri` (and `asset.extras.lookdev.images`) following; or,
 * with `fur` false, every external image no texture samples is dropped from the `.glb`, with its
 * `asset.extras.lookdev.images` entry. Returns the tier's side files. `sides` are the source's.
 */
export function tierSideImages(
  glb: Glb,
  sides: SideFile[],
  options: { maxPx?: number; fur: boolean; rename: (name: string) => string },
): SideFile[] {
  const json = glb.json;
  const images = json.images ?? [];
  const byName = new Map(sides.map((s) => [s.name, s]));
  const sampled = new Set((json.textures ?? []).map((t) => t.source));
  const lookdev = lookdevImages(glb);
  // Source and tier files share a folder. Match checkWrites even on case-sensitive hosts.
  const key = (name: string) => posix.normalize(name).toLowerCase();
  const reserved = new Set(sides.map((side) => key(side.name)));
  const tierNames = new Map(sides.map((side) => [key(options.rename(side.name)), side]));
  const out = new Map<string, { file: SideFile; resized: boolean }>();
  const fit = (side: SideFile) => {
    const previous = out.get(side.name);
    if (previous) return previous;
    const fitted: FittedImage =
      options.maxPx === undefined
        ? side
        : fitImage(side.bytes, side.mediaType, options.maxPx, side.name);
    let name = options.rename(side.name);
    if (fitted.extension && !name.endsWith(fitted.extension)) {
      const stem = name.slice(0, name.length - posix.extname(side.name).length);
      name = stem + fitted.extension;
      for (let n = 2; ; n++) {
        const path = key(name);
        const owner = tierNames.get(path);
        if (!reserved.has(path) && (!owner || owner === side)) {
          reserved.add(path);
          break;
        }
        name = `${stem}.${n}${fitted.extension}`;
      }
    }
    const file = { ...side, name, bytes: fitted.bytes, mediaType: fitted.mediaType };
    const result = { file, resized: fitted.extension !== undefined };
    out.set(side.name, result);
    return result;
  };
  // Side files the `.glb` does not reference (look-dev's copy of the embedded base colour) are
  // not fur: every tier keeps them, fitted.
  const referenced = new Set(images.map((image) => imageName(image.uri)));
  for (const side of sides) {
    if (!referenced.has(side.name) && side.mediaType.startsWith("image/")) fit(side);
  }
  if (!options.fur) {
    const keep: number[] = [];
    images.forEach((image, i) => {
      const external = image.uri !== undefined && !image.uri.startsWith("data:");
      if (!external || sampled.has(i)) keep.push(i);
    });
    const remap = new Map(keep.map((old, i) => [old, i]));
    json.images = keep.map((i) => images[i]!);
    for (const texture of json.textures ?? []) {
      if (texture.source !== undefined) texture.source = remap.get(texture.source)!;
    }
    for (const [field, entry] of Object.entries(lookdev ?? {})) {
      const moved = entry.image === undefined ? undefined : remap.get(entry.image);
      if (moved === undefined) delete lookdev![field];
      else entry.image = moved;
    }
  }
  for (const [i, image] of (json.images ?? []).entries()) {
    const path = imageName(image.uri);
    const side = path === undefined ? undefined : byName.get(path);
    if (!side) continue;
    const { file, resized } = fit(side);
    const name = file.name;
    image.uri = name.split("/").map(encodeURIComponent).join("/");
    if (image.mimeType || resized) image.mimeType = file.mediaType;
    for (const entry of Object.values(lookdev ?? {})) {
      if (entry.image === i && entry.uri !== undefined) entry.uri = name;
    }
  }
  return [...out.values()].map(({ file }) => file);
}
