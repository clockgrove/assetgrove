/**
 * A region of a source image named with its path: `<file>#xywh=<x>,<y>,<w>,<h>` in pixels or
 * `<file>#xywh=percent:<x>,<y>,<w>,<h>`, the media-fragment box the library's review records use
 * (src/library/review.ts), and a mask, `<file>#mask=<mask.png>` or `<file>#xywh=…&mask=<mask.png>`,
 * whose excluded pixels become transparent. Every option that takes a source image reads it through
 * here, so the command sees only the region's included pixels. A file that exists exactly as
 * written, `#` included, is that file. The part `use=local`, alone or joined with `&` to the
 * others (`<file>#use=local`, `<file>#xywh=…&use=local`), marks the image local: it may be
 * read, never sent to a provider (src/local-use.ts).
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { InputError } from "../errors.ts";
import { LOCAL_SUFFIX, noteRead, suffixSource } from "../local-use.ts";
import type { LocalImage } from "../local-use.ts";
import { readDigitalSourceType } from "../metadata.ts";
import { isLfsPointer, referenceImageProblem, sha256, sniffMediaType } from "../request.ts";
import type { LoadedReference, SourceRegion } from "../types.ts";
import { decodeAs } from "./decode.ts";
import { exifOrientation } from "./file-metadata.ts";
import { isHeif } from "./heif-decode.ts";
import { sentImage } from "./sent.ts";
import { createRaster, decodePngWithAlpha, encodePng, encodeReferencePng } from "./raster.ts";
import type { Raster } from "./raster.ts";

/** The syntax, as error messages and help name it. */
export const REGION_SYNTAX =
  "<file>#xywh=<x>,<y>,<w>,<h> (pixels), <file>#xywh=percent:<x>,<y>,<w>,<h>, <file>#mask=<mask.png> or <file>#xywh=<x>,<y>,<w>,<h>&mask=<mask.png>, each optionally with &use=local (or <file>#use=local alone)";

const NUMBER = "(\\d+(?:\\.\\d+)?)";
const BOX = new RegExp(`^xywh=(pixel:|percent:)?${NUMBER},${NUMBER},${NUMBER},${NUMBER}$`);

/** An option's value split into its file and, when it names them, its region's selector and mask path. */
export interface ImageArg {
  path: string;
  selector?: string;
  mask?: string;
  /** `local` when the value carries the `use=local` part. */
  use?: "local";
}

/** The fragment without its `use=local` part (first or last), and whether it had one. */
function withoutUse(fragment: string): { rest: string; local: boolean } {
  if (fragment === LOCAL_SUFFIX) return { rest: "", local: true };
  if (fragment.startsWith(`${LOCAL_SUFFIX}&`))
    return { rest: fragment.slice(LOCAL_SUFFIX.length + 1), local: true };
  if (fragment.endsWith(`&${LOCAL_SUFFIX}`))
    return { rest: fragment.slice(0, -LOCAL_SUFFIX.length - 1), local: true };
  return { rest: fragment, local: false };
}

/** Splits `value` (an option `option`'s); a malformed suffix is bad input naming the option. */
export function splitImageArg(value: string, option: string, baseDir = process.cwd()): ImageArg {
  const at = value.lastIndexOf("#");
  if (at < 0 || existsSync(resolve(baseDir, value))) return { path: value };
  const { rest: fragment, local } = withoutUse(value.slice(at + 1));
  const use = local ? { use: "local" as const } : {};
  if (fragment === "") return { path: value.slice(0, at), ...use };
  const join = fragment.indexOf("&mask=");
  const [selector, mask] = fragment.startsWith("mask=")
    ? [undefined, fragment.slice("mask=".length)]
    : join >= 0
      ? [fragment.slice(0, join), fragment.slice(join + "&mask=".length)]
      : [fragment, undefined];
  if (mask === "")
    throw new InputError(
      `${option} ${value}: "#${fragment}" names no mask; write ${REGION_SYNTAX}`,
    );
  if (selector === undefined) return { path: value.slice(0, at), mask: mask as string, ...use };
  const match = BOX.exec(selector);
  if (!match)
    throw new InputError(
      `${option} ${value}: "#${fragment}" is not a region; write ${REGION_SYNTAX}`,
    );
  const [, unit, ...parts] = match;
  const [, , w, h] = parts.map(Number) as [number, number, number, number];
  if (unit !== "percent:" && parts.some((p) => p?.includes(".")))
    throw new InputError(`${option} ${value}: a pixel region takes whole numbers`);
  if (w === 0 || h === 0) throw new InputError(`${option} ${value}: the region has zero size`);
  return { path: value.slice(0, at), selector, ...(mask !== undefined && { mask }), ...use };
}

/** The pixel box `selector` names in a `width` x `height` image; undefined when it does not fit. */
export function regionBox(selector: string, width: number, height: number) {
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

export function crop(
  src: Raster,
  box: { x: number; y: number; width: number; height: number },
): Raster {
  const out = createRaster(box.width, box.height);
  for (let row = 0; row < box.height; row++) {
    const from = ((box.y + row) * src.width + box.x) * 4;
    out.data.set(src.data.subarray(from, from + box.width * 4), row * box.width * 4);
  }
  return out;
}

/**
 * Reads mask `maskPath` (against the working directory) for a `width` x `height` image: one flag per
 * pixel, set where the mask includes it. An alpha mask (PNG colour types 4 and 6) includes alpha at
 * least 128; any other PNG its grey value (an RGB pixel's luma) at least 128.
 */
export async function readMask(
  maskPath: string,
  option: string,
  value: string,
  width: number,
  height: number,
) {
  const full = resolve(maskPath);
  let bytes: Uint8Array;
  let mask: Raster;
  let alpha: boolean;
  try {
    bytes = new Uint8Array(await readFile(full));
    if (sniffMediaType(bytes) !== "image/png") throw new Error("it is not a PNG");
    ({ raster: mask, alpha } = decodePngWithAlpha(bytes));
  } catch (error) {
    throw new InputError(
      `cannot read ${option} ${value}'s mask ${full}: ${(error as Error).message}`,
      {
        cause: error,
      },
    );
  }
  if (mask.width !== width || mask.height !== height)
    throw new InputError(
      `${option} ${value}: the mask is ${mask.width}x${mask.height}, not the ${width}x${height} it masks`,
    );
  const d = mask.data;
  const included = new Uint8Array(width * height);
  let any = false;
  for (let p = 0; p < included.length; p++) {
    const i = p * 4;
    const level = alpha
      ? (d[i + 3] as number)
      : Math.round(
          0.299 * (d[i] as number) + 0.587 * (d[i + 1] as number) + 0.114 * (d[i + 2] as number),
        );
    if (level >= 128) {
      included[p] = 1;
      any = true;
    }
  }
  if (!any) throw new InputError(`${option} ${value}: the mask includes no pixel`);
  return { included, sha256: sha256(bytes) };
}

/** A source image as a command uses it: the region's pixels when one is named, else the file's bytes. */
export interface SourceImage {
  /** The file's path, as given, without the region. */
  path: string;
  bytes: Uint8Array;
  mediaType: string;
  region?: SourceRegion;
  /** Set when the image is marked local, by the option's suffix or a loaded bible. */
  local?: LocalImage;
}

/**
 * Reads option `option`'s image. With a region, the box is cropped from the image as displayed and
 * re-encoded as a lossless PNG; a box outside the image, of zero size, or on a file that does not
 * decode is bad input naming the option. Read whole with `reference` (an image a model is sent or
 * a bible keeps), it is what `sentImage` gives: as displayed, without its metadata. Read whole
 * without, it is the file itself, unless its pixels are not as displayed (a HEIC or HEIF, or an
 * EXIF orientation to apply): then it too is decoded and becomes a lossless PNG. Whenever the
 * bytes are not the file's, `region` holds the file's own hash and type.
 */
export async function readSourceImage(
  value: string,
  option: string,
  baseDir = process.cwd(),
  {
    reference = false,
    inspect,
  }: { reference?: boolean; inspect?: (file: Uint8Array, path: string) => Promise<void> } = {},
): Promise<SourceImage> {
  const arg = splitImageArg(value, option, baseDir);
  const { path, use } = arg;
  const full = resolve(baseDir, path);
  let file: Uint8Array;
  try {
    file = new Uint8Array(await readFile(full));
  } catch (error) {
    throw new InputError(`cannot read ${option} ${full}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  const pointer = isLfsPointer(file) ? referenceImageProblem(file, full) : undefined;
  if (pointer !== undefined) throw new InputError(`${option} ${full} ${pointer}`);
  await inspect?.(file, path);
  const read = noteRead(full, path, file, use === "local" ? suffixSource(option) : undefined);
  const image = await sourceImageOf(file, arg, option, value, { reference });
  return { ...image, ...(read && { local: read }) };
}

/**
 * `readSourceImage`'s part after the read: the image `file`, which option `option`'s `value` gave
 * through `arg`, as the command uses it. A video's frame takes it too (src/turnaround-video.ts), so
 * a frame is cropped, masked and sent as a photo is.
 */
export async function sourceImageOf(
  file: Uint8Array,
  arg: ImageArg,
  option: string,
  value: string,
  { reference = false } = {},
): Promise<SourceImage> {
  const { path, selector, mask } = arg;
  const mediaType = sniffMediaType(file);
  const whole = selector === undefined && mask === undefined;
  if (whole && reference) return { path, ...(await sentImage(file, `${option} ${path}`)) };
  if (whole && !isHeif(mediaType) && exifOrientation(file, mediaType) === 1)
    return { path, bytes: file, mediaType };
  let image = await decodeAs(file, mediaType, `${option} ${path}`);
  if (selector !== undefined) {
    const box = regionBox(selector, image.width, image.height);
    if (box === undefined)
      throw new InputError(
        `${option} ${value}: the region lies outside the ${image.width}x${image.height} image`,
      );
    if (box.width === 0 || box.height === 0)
      throw new InputError(`${option} ${value}: the region has zero size`);
    image = crop(image, box);
  }
  let maskRecord: SourceRegion["mask"];
  if (mask !== undefined) {
    const { included, sha256: maskHash } = await readMask(
      mask,
      option,
      value,
      image.width,
      image.height,
    );
    included.forEach((inside, p) => {
      if (!inside) image.data.fill(0, p * 4, p * 4 + 4);
    });
    maskRecord = { path: mask, sha256: maskHash };
  }
  const embedded = readDigitalSourceType(file, mediaType);
  return {
    path,
    bytes: reference ? encodeReferencePng(image) : encodePng(image),
    mediaType: "image/png",
    region: {
      ...(selector !== undefined && { selector }),
      ...(maskRecord && { mask: maskRecord }),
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
  const image = await readSourceImage(value, option, baseDir, { reference: true });
  const problem = referenceImageProblem(image.bytes, resolve(baseDir, image.path));
  if (problem) throw new InputError(`${option} ${image.path} ${problem}`);
  return {
    role,
    path: image.path,
    mediaType: image.mediaType,
    bytes: image.bytes,
    sha256: sha256(image.bytes),
    ...(image.region && { region: image.region }),
    ...(image.local && { local: image.local }),
  };
}

/** The record fields naming a source's region and mask beside the file: `region` and `mask`, each when given. */
function regionFields(region: SourceRegion | undefined): {
  region?: string;
  mask?: { path: string; sha256: string };
} {
  return {
    ...(region?.selector !== undefined && { region: region.selector }),
    ...(region?.mask !== undefined && { mask: region.mask }),
  };
}

/** How a record names a source: the file's sha256 and media type, and the region and mask when given. */
export function sourceRecord(ref: {
  sha256: string;
  mediaType: string;
  region?: SourceRegion | undefined;
}) {
  return ref.region
    ? { sha256: ref.region.sha256, mediaType: ref.region.mediaType, ...regionFields(ref.region) }
    : { sha256: ref.sha256, mediaType: ref.mediaType };
}

/** File provenance where the record carries a path and optional selection, without a media type. */
export function sourcePath(ref: LoadedReference) {
  const { mediaType: _, ...fields } = sourceRecord(ref);
  return { path: ref.path, ...fields };
}

export function referenceRecord(ref: LoadedReference) {
  return { role: ref.role, path: ref.path, sha256: sourceRecord(ref).sha256 };
}
