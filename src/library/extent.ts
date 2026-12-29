/**
 * The extent of one exact version of a picked asset, and the bounds check of a note's anchor
 * against it (docs/library.md, Anchors). An anchor names part of a version: a frame range of a
 * strip (`ag:frames`), a cell of an atlas (`ag:cell`) or a time range of a track (a `t=` selector).
 * The valid range is measured from the version's own bytes, never assumed: frames and cells from
 * the image size and the frame layout its provenance records, the duration through music-metadata.
 * The image size is read from the header, never by decoding: PNG, JPEG and WebP through the
 * repository's header reader, KTX2 through ktx-parse. Bytes neither reader nor music-metadata
 * measures are named as unmeasured, so a refusal says the type could not be measured.
 */
import type { Size, Point } from "../types.ts";
import { readFile } from "node:fs/promises";
import { read as readKtx2 } from "ktx-parse";
import { InputError } from "../errors.ts";
import { imageSize } from "../model3d/scene.ts";
import type { LoadedAsset } from "./actions.ts";
import { pickedRecord } from "./picked.ts";
import { sha256Hex } from "./canonical.ts";
import { localLfsObjectPath, readMedia } from "./lfs.ts";
import { parseTimeFragment } from "./review.ts";
import type { Version } from "./review.ts";

/** A note's anchor on a version, as a review target carries it. */
export interface Anchor {
  frames?: { from: number; to: number };
  cell?: { column: number; row: number };
  /** Seconds, from a Media Fragments `t=` selector. */
  time?: { start: number; end: number };
}

/** What a version holds: its frames and atlas grid when it is an image, its duration when timed. */
export interface VersionExtent {
  /** The version's number in the stack, for messages. */
  version: number;
  image?: { width: number; height: number };
  /** The frame count and grid, when the version's provenance records its frame layout. */
  layout?: { frames: number; columns: number; rows: number };
  /** Seconds, when the bytes are a track music-metadata reads a duration from. */
  duration?: number;
  /** Why the bytes could not be measured, when they could not. */
  unmeasured?: string;
}

/** The version's bytes: the working file when they are the version's, else the local Git LFS store. */
async function versionBytes(asset: LoadedAsset, sha256: string): Promise<Uint8Array | undefined> {
  try {
    const media = await readMedia(asset.mediaPath);
    if (media.kind !== "lfs-pointer" && media.sha256 === sha256) return media.bytes;
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
  }
  const object = localLfsObjectPath(asset.dir, sha256);
  if (object === undefined) return undefined;
  const bytes = await readFile(object).catch(() => undefined);
  return bytes !== undefined && sha256Hex(bytes) === sha256 ? new Uint8Array(bytes) : undefined;
}

/** Prefer top-level strip parameters. Older applied strips kept their layout under postprocess. */
export function stripParameters(parameters: unknown) {
  const top = (parameters && typeof parameters === "object" ? parameters : {}) as Record<
    string,
    unknown
  >;
  const post = (
    top["postprocess"] !== null && typeof top["postprocess"] === "object" ? top["postprocess"] : {}
  ) as Record<string, unknown>;
  const frame = (top["frame"] ?? post["frame"]) as Record<string, unknown> | undefined;
  const count = top["frameCount"] ?? post["frameCount"];
  const anchor = top["anchor"] ?? post["anchor"] ?? top["groundPoint"] ?? post["groundPoint"];
  return { frame, count, anchor };
}

/** Registration can be recovered even from a sidecar without a frame count. */
export function stripGeometry(parameters: unknown, fallbackFrame: () => Size) {
  const { frame: recorded, count, anchor: point } = stripParameters(parameters);
  const widthPx = recorded?.["width"];
  const heightPx = recorded?.["height"];
  const frame = {
    width: typeof widthPx === "number" && widthPx > 0 ? widthPx : fallbackFrame().width,
    height: typeof heightPx === "number" && heightPx > 0 ? heightPx : fallbackFrame().height,
  };
  const at = point as Partial<Point> | undefined;
  const anchor =
    Number.isInteger(at?.x) &&
    Number.isInteger(at?.y) &&
    (at?.x as number) >= 0 &&
    (at?.x as number) < frame.width &&
    (at?.y as number) >= 0 &&
    (at?.y as number) < frame.height
      ? (at as Point)
      : undefined;
  return { frame, count, ...(anchor && { anchor: { x: anchor.x, y: anchor.y } }) };
}

/** A complete layout is required to address a frame in review or a thumbnail. */
export function frameLayoutOf(parameters: unknown) {
  const { frame, count } = stripParameters(parameters);
  const width = frame?.["width"];
  const height = frame?.["height"];
  const positive = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0;
  if (!positive(width) || !positive(height) || !positive(count)) return undefined;
  return { width, height, count };
}

/** Measures `version` of `asset` from its own bytes. */
export async function versionExtent(asset: LoadedAsset, version: Version): Promise<VersionExtent> {
  const number = asset.record.versions.findIndex((v) => v.sha256 === version.sha256) + 1;
  const extent: VersionExtent = { version: number };
  const bytes = await versionBytes(asset, version.sha256);
  if (bytes === undefined) {
    extent.unmeasured = `the bytes of version ${number} are neither the working file nor in the local Git LFS store`;
    return extent;
  }
  const image = sizeOf(bytes);
  if (image !== undefined) {
    extent.image = image;
    // The current file can overwrite a previous version’s record at the same path.
    const current = asset.record.versions.at(-1)?.sha256 === version.sha256;
    const layout = current
      ? frameLayoutOf(pickedRecord(asset.mediaPath, asset.assetId).record?.parameters)
      : undefined;
    if (layout !== undefined) {
      const columns = Math.floor(image.width / layout.width);
      const rows = Math.floor(image.height / layout.height);
      extent.layout = { frames: Math.min(layout.count, columns * rows), columns, rows };
    } else if (current) {
      // An image with no recorded frame layout is one frame and one cell.
      extent.layout = { frames: 1, columns: 1, rows: 1 };
    }
    return extent;
  }
  // Imported on first use, so a process that measures no audio never loads it.
  const { parseBuffer } = await import("music-metadata");
  try {
    const { format } = await parseBuffer(bytes, undefined, { duration: true, skipCovers: true });
    if (typeof format.duration === "number" && Number.isFinite(format.duration)) {
      extent.duration = format.duration;
    }
  } catch {
    // Not a track music-metadata reads.
  }
  if (extent.duration === undefined) {
    extent.unmeasured = `the media type of version ${number} could not be measured: no reader here gives its image size or its duration`;
  }
  return extent;
}

/** Width and height from an image header, or undefined when no reader here knows the type. */
function sizeOf(bytes: Uint8Array): { width: number; height: number } | undefined {
  const size = imageSize(bytes);
  if (size !== undefined && size.width > 0 && size.height > 0) return size;
  try {
    const ktx = readKtx2(bytes);
    if (ktx.pixelWidth > 0) return { width: ktx.pixelWidth, height: Math.max(ktx.pixelHeight, 1) };
  } catch {
    // Not a KTX2 container.
  }
  return undefined;
}

const seconds = (n: number) => `${Number(n.toFixed(3))}`;

/**
 * Refuses (InputError) an anchor that does not fit the version: each message names the selector,
 * what it asked for and the version's valid range.
 */
export function checkAnchor(anchor: Anchor, extent: VersionExtent, assetId: string): void {
  const of = `version ${extent.version} of ${assetId}`;
  const unmeasured = (selector: string, what: string) =>
    new InputError(
      `${selector} needs ${what}, but ${extent.unmeasured ?? `${of} has none`}; anchor the note without ${selector}`,
    );
  if (anchor.frames !== undefined || anchor.cell !== undefined) {
    const selector = anchor.frames !== undefined ? "ag:frames" : "ag:cell";
    if (extent.layout === undefined) {
      if (extent.unmeasured === undefined && extent.image !== undefined) {
        throw new InputError(
          `${selector} needs the frame layout of ${of}, which only the current version's provenance records; anchor the current version`,
        );
      }
      throw unmeasured(selector, "an image");
    }
    const { frames, columns, rows } = extent.layout;
    if (anchor.frames !== undefined) {
      const { from, to } = anchor.frames;
      if (to >= frames) {
        throw new InputError(
          `ag:frames ${from}-${to} is outside ${of}: valid frames are 0-${frames - 1}`,
        );
      }
    }
    if (anchor.cell !== undefined) {
      const { column, row } = anchor.cell;
      if (column >= columns || row >= rows) {
        throw new InputError(
          `ag:cell ${column},${row} is outside ${of}: valid cells are columns 0-${columns - 1}, rows 0-${rows - 1}`,
        );
      }
    }
  }
  if (anchor.time !== undefined) {
    if (extent.duration === undefined) throw unmeasured("selector t=", "a duration");
    const { start, end } = anchor.time;
    if (end > extent.duration) {
      throw new InputError(
        `selector t=${seconds(start)},${seconds(end)} is outside ${of}: the valid time range is 0-${seconds(extent.duration)} s`,
      );
    }
  }
}

/** The anchor a review target carries, read back from its members. */
export function anchorOf(target: unknown): Anchor | undefined {
  if (target === null || typeof target !== "object") return undefined;
  const t = target as Record<string, unknown>;
  const anchor: Anchor = {};
  const frames = t["ag:frames"] as Anchor["frames"] | undefined;
  if (frames !== undefined) anchor.frames = { from: frames.from, to: frames.to };
  const cell = t["ag:cell"] as Anchor["cell"] | undefined;
  if (cell !== undefined) anchor.cell = { column: cell.column, row: cell.row };
  const selector = t["selector"] as { value?: unknown } | undefined;
  const time = typeof selector?.value === "string" ? parseTimeFragment(selector.value) : undefined;
  if (time !== undefined) anchor.time = time;
  return Object.keys(anchor).length === 0 ? undefined : anchor;
}

/** The target members that store `anchor` (merged into a version target). */
export function anchorMembers(anchor: Anchor): Record<string, unknown> {
  return {
    ...(anchor.frames && { "ag:frames": { from: anchor.frames.from, to: anchor.frames.to } }),
    ...(anchor.cell && { "ag:cell": { column: anchor.cell.column, row: anchor.cell.row } }),
    ...(anchor.time && {
      selector: {
        type: "FragmentSelector",
        conformsTo: "http://www.w3.org/TR/media-frags/",
        value: `t=${anchor.time.start},${anchor.time.end}`,
      },
    }),
  };
}

/** One line naming an anchor, for human output: `frames 2-5, cell 1,0, time 0.5-1.25 s`. */
export function describeAnchor(anchor: Anchor | undefined): string {
  if (anchor === undefined) return "";
  return [
    anchor.frames && `frames ${anchor.frames.from}-${anchor.frames.to}`,
    anchor.cell && `cell ${anchor.cell.column},${anchor.cell.row}`,
    anchor.time && `time ${seconds(anchor.time.start)}-${seconds(anchor.time.end)} s`,
  ]
    .filter(Boolean)
    .join(", ");
}
