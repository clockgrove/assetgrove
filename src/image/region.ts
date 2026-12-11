/**
 * A region of a source image named with its path: `<file>#xywh=<x>,<y>,<w>,<h>` in pixels or
 * `<file>#xywh=percent:<x>,<y>,<w>,<h>`, the media-fragment box the library's review records use
 * (src/library/review.ts). Every option that takes a source image reads it through here, so the
 * command sees only the region's pixels. A file that exists exactly as written, `#` included, is
 * that file.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { InputError } from "../errors.ts";
import { readDigitalSourceType } from "../metadata.ts";
import { referenceImageProblem, sha256, sniffMediaType } from "../request.ts";
import type { LoadedReference, SourceRegion } from "../types.ts";
import { createRaster, decodeImage, encodePng } from "./raster.ts";
import type { Raster } from "./raster.ts";
import { decodeWebp } from "./webp-decode.ts";

/** The syntax, as error messages and help name it. */
export const REGION_SYNTAX =
  "<file>#xywh=<x>,<y>,<w>,<h> (pixels) or <file>#xywh=percent:<x>,<y>,<w>,<h>";

const NUMBER = "(\\d+(?:\\.\\d+)?)";
const BOX = new RegExp(`^xywh=(pixel:|percent:)?${NUMBER},${NUMBER},${NUMBER},${NUMBER}$`);

/** An option's value split into its file and, when it names one, its region's selector. */
export interface ImageArg {
  path: string;
  selector?: string;
}

/** Splits `value` (an option `option`'s); a malformed suffix is bad input naming the option. */
export function splitImageArg(value: string, option: string, baseDir = process.cwd()): ImageArg {
  const at = value.lastIndexOf("#");
  if (at < 0 || existsSync(resolve(baseDir, value))) return { path: value };
  const selector = value.slice(at + 1);
  const match = BOX.exec(selector);
  if (!match)
    throw new InputError(
      `${option} ${value}: "#${selector}" is not a region; write ${REGION_SYNTAX}`,
    );
  const [, unit, ...parts] = match;
  const [, , w, h] = parts.map(Number) as [number, number, number, number];
  if (unit !== "percent:" && parts.some((p) => p?.includes(".")))
    throw new InputError(`${option} ${value}: a pixel region takes whole numbers`);
  if (w === 0 || h === 0) throw new InputError(`${option} ${value}: the region has zero size`);
  return { path: value.slice(0, at), selector };
}

/** The pixel box `selector` names in a `width` x `height` image; undefined when it does not fit. */
function regionBox(selector: string, width: number, height: number) {
  const [, unit, ...parts] = BOX.exec(selector) as RegExpExecArray;
  let [x, y, w, h] = parts.map(Number) as [number, number, number, number];
  if (unit === "percent:") {
    if (x + w > 100 || y + h > 100) return undefined;
    const x1 = Math.round(((x + w) * width) / 100);
    const y1 = Math.round(((y + h) * height) / 100);
    x = Math.round((x * width) / 100);
    y = Math.round((y * height) / 100);
    [w, h] = [x1 - x, y1 - y];
  }
  return x + w > width || y + h > height ? undefined : { x, y, width: w, height: h };
}

function crop(src: Raster, box: { x: number; y: number; width: number; height: number }): Raster {
  const out = createRaster(box.width, box.height);
  for (let row = 0; row < box.height; row++) {
    const from = ((box.y + row) * src.width + box.x) * 4;
    out.data.set(src.data.subarray(from, from + box.width * 4), row * box.width * 4);
  }
  return out;
}

/** A source image as a command uses it: the region's pixels when one is named, else the file's bytes. */
export interface SourceImage {
  /** The file's path, as given, without the region. */
  path: string;
  bytes: Uint8Array;
  mediaType: string;
  region?: SourceRegion;
}

/**
 * Reads option `option`'s image. With a region, the box is cropped and re-encoded as a lossless PNG;
 * a box outside the image, of zero size, or on a file that does not decode is bad input naming the
 * option.
 */
export async function readSourceImage(
  value: string,
  option: string,
  baseDir = process.cwd(),
): Promise<SourceImage> {
  const { path, selector } = splitImageArg(value, option, baseDir);
  const full = resolve(baseDir, path);
  let file: Uint8Array;
  try {
    file = new Uint8Array(await readFile(full));
  } catch (error) {
    throw new InputError(`cannot read ${option} ${full}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  const mediaType = sniffMediaType(file);
  if (selector === undefined) return { path, bytes: file, mediaType };
  let image: Raster;
  try {
    image = mediaType === "image/webp" ? await decodeWebp(file, path) : decodeImage(file);
  } catch (error) {
    throw new InputError(`${option} ${path}: a region needs a PNG, JPEG or WebP image`, {
      cause: error,
    });
  }
  const box = regionBox(selector, image.width, image.height);
  if (box === undefined)
    throw new InputError(
      `${option} ${value}: the region lies outside the ${image.width}x${image.height} image`,
    );
  if (box.width === 0 || box.height === 0)
    throw new InputError(`${option} ${value}: the region has zero size`);
  const embedded = readDigitalSourceType(file, mediaType);
  return {
    path,
    bytes: encodePng(crop(image, box)),
    mediaType: "image/png",
    region: {
      selector,
      sha256: sha256(file),
      mediaType,
      ...(embedded !== undefined && { digitalSourceType: embedded }),
    },
  };
}

/** `readSourceImage` as a model's reference image, refused as `loadReference` refuses one. */
export async function loadSourceReference(
  value: string,
  option: string,
  role: string,
  baseDir = process.cwd(),
): Promise<LoadedReference> {
  const image = await readSourceImage(value, option, baseDir);
  const problem = referenceImageProblem(image.bytes);
  if (problem) throw new InputError(`${option} ${image.path} ${problem}`);
  return {
    role,
    path: image.path,
    mediaType: image.mediaType,
    bytes: image.bytes,
    sha256: sha256(image.bytes),
    ...(image.region && { region: image.region }),
  };
}

/** How a record names a source: the file's sha256 and media type, and the region when there is one. */
export function sourceRecord(ref: { sha256: string; mediaType: string; region?: SourceRegion }) {
  return ref.region
    ? { sha256: ref.region.sha256, mediaType: ref.region.mediaType, region: ref.region.selector }
    : { sha256: ref.sha256, mediaType: ref.mediaType };
}
