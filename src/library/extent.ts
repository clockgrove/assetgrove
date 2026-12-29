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
import { readFile } from "node:fs/promises";
import { read as readKtx2 } from "ktx-parse";
import { InputError } from "../errors.ts";
import { imageSize } from "../model3d/scene.ts";
import type { LoadedAsset } from "./actions.ts";
import { recordedFrameParameters } from "../frames.ts";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { provenanceLayout } from "../handoff.ts";
import type { PresetRegistry } from "../handoff/presets/index.ts";
import { PROFILE_PATH } from "../init.ts";
import { loadProfile } from "../inputs.ts";
import { layoutValues, relativeRecordPath } from "../paths.ts";
import type { AssetSpec, TargetProfile } from "../types.ts";
import { assetIdOf, foundCard, readOwnReview, type FoundCard } from "./write.ts";
import { readRun, RUN_FILE } from "../loop.ts";
import { DEFAULT_RUNS } from "../runs/plan.ts";
import { handoffRun, latestRunVersion, type ReviewRecord } from "./review.ts";
import { projectRoot } from "../bible.ts";
import { isFacing } from "../animation/facing.ts";
import { IMPORT_FILE, readImport, writtenFamilySpec } from "../sheet/import.ts";
import { DEFAULT_IMPORTS, findProvenance, targetFromLibrary } from "./adopt.ts";
import { sha256Hex } from "./canonical.ts";
import { localLfsObjectPath, readMedia } from "./lfs.ts";
import { libraryPath } from "./paths.ts";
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

/** The frame size and count a provenance's parameters record, at the top or under `postprocess`. */
export function frameLayoutOf(
  parameters: unknown,
): { width: number; height: number; count: number } | undefined {
  const { frame, frameCount: count } = recordedFrameParameters(parameters);
  const width = frame?.width;
  const height = frame?.height;
  const positive = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0;
  if (!positive(width) || !positive(height) || !positive(count)) return undefined;
  return { width, height, count };
}

/** Read a card's record, including one embedded in a manifest. Older sidecars can be partial. */
export async function readStripRecord(path: string, sidecar = path) {
  try {
    const value = JSON.parse(await readFile(path, "utf8"));
    const partial =
      path === sidecar &&
      path.endsWith(".provenance.json") &&
      value &&
      typeof value === "object" &&
      ["parameters", "digitalSourceType", "sources", "sourceFile", "sheet", "origin"].some(
        (key) => key in value,
      );
    const data = findProvenance(value) ?? (partial ? value : undefined);
    if (data && typeof data === "object")
      return { found: true, path, data: data as Record<string, unknown> };
  } catch {
    // No readable record.
  }
  return { found: false, path, data: {} as Record<string, unknown> };
}

interface RecordContext {
  profile: TargetProfile;
  target: string;
  registry?: PresetRegistry | undefined;
  spec?: AssetSpec;
}

/** A card omits custom spec fields. A retained pick can still supply them after an edit. */
async function stagedSpec(target: string, card: FoundCard, review: ReviewRecord) {
  const picked = latestRunVersion(review);
  if (!picked || !/^(?!\.{1,2}$)[A-Za-z0-9._-]+$/.test(picked.run)) return undefined;
  const dir = libraryPath(target, target, DEFAULT_RUNS + "/" + picked.run, "picked run");
  // Match adoptSource: a staged run takes precedence over an import with the same id.
  if (existsSync(join(dir, RUN_FILE))) {
    const run = await readRun(dir);
    if (run.runId !== picked.run || !run.spec || assetIdOf(run.spec) !== card.id) return undefined;
    return run.spec;
  }

  const family = picked.candidate;
  if (!family) return undefined;
  const importDir = libraryPath(target, target, DEFAULT_IMPORTS + "/" + picked.run, "sheet import");
  if (!existsSync(join(importDir, IMPORT_FILE))) return undefined;
  const record = await readImport(importDir);
  if (record.importId !== picked.run) return undefined;
  const { action, facing } = card;
  const spec = writtenFamilySpec(
    record,
    family,
    action && isFacing(facing) ? { action, facing } : undefined,
  );
  return spec && assetIdOf(spec) === card.id ? spec : undefined;
}

/** Handoff may link a plain manifest when the record is outside the library. */
export async function resolveRecord(
  card: FoundCard,
  root: string,
  media: string,
  layout?: RecordContext,
  review?: ReviewRecord,
) {
  const sidecar = media + ".provenance.json";
  if (card.provenanceResource !== undefined) {
    const link = libraryPath(
      root,
      card.dir,
      card.provenanceResource,
      join(card.dir, card.id + ".md"),
    );
    const linked = await readStripRecord(link, sidecar);
    if (linked.found) return linked;
  }
  let unresolved = !layout;
  if (layout) {
    const { profile, target, registry } = layout;
    const family = card.animationFamily;
    const spec: AssetSpec = layout.spec ?? {
      kind: card.kind ?? "sprite-strip",
      assetId:
        family && card.id.endsWith("-" + family) ? card.id.slice(0, -family.length - 1) : card.id,
      ...(family && { animationFamily: family }),
      ...(card.subject && { subject: card.subject }),
      ...(card.action && { action: card.action }),
      ...(card.facing && { facing: card.facing }),
    };
    review ??= await readOwnReview(
      join(card.dir, card.id + ".review.json"),
      root,
      card.dir,
      undefined,
    );
    const run = review && handoffRun(review);
    const render = (input: AssetSpec) => {
      const context = {
        ...layoutValues(profile, input, card.origin?.kind, card.license ?? profile.license),
        bible: { version: card.bible },
        run,
        output: {
          extension: extname(media).slice(1),
          sha256: card.sha256,
          mediaType: card.mediaType,
        },
      };
      return provenanceLayout(
        { profile, spec: input, ...(registry && { registry }), context },
        relativeRecordPath(target, media),
      );
    };
    let rel = render(spec);
    if (rel === undefined && !layout.spec && review) {
      const staged = await stagedSpec(target, card, review);
      if (staged) rel = render(staged);
    }
    unresolved = rel === undefined;
    if (rel !== undefined) {
      const path = libraryPath(target, target, rel, "profile provenance");
      const configured = await readStripRecord(path, sidecar);
      if (path === sidecar || configured.found) return configured;
    }
  }
  const adjacent = await readStripRecord(sidecar);
  if (!adjacent.found && unresolved && review && latestRunVersion(review)) {
    throw new InputError(
      layout
        ? `Cannot locate provenance for picked asset ${card.id}. Restore its staged run or sheet import to resolve the profile layout.`
        : `Give --profile to locate the provenance of picked asset ${card.id} before sending it`,
    );
  }
  return adjacent;
}

export type RecordOptions = Partial<RecordContext>;

export async function assetRecord(asset: LoadedAsset, options: RecordOptions = {}) {
  let { profile, target } = options;
  const { registry, spec } = options;
  if (!profile) {
    target ??= projectRoot(asset.dir);
    const path = target && join(target, PROFILE_PATH);
    if (path && existsSync(path)) profile = (await loadProfile(path)).value;
  }
  const layout = profile && {
    profile,
    target: target ?? targetFromLibrary(asset.config.root, profile),
    registry,
    ...(spec && { spec }),
  };
  return resolveRecord(
    foundCard(asset.card, asset.dir, asset.assetId),
    asset.config.root,
    asset.mediaPath,
    layout,
    asset.record,
  );
}

async function currentParameters(asset: LoadedAsset): Promise<unknown> {
  try {
    return (await assetRecord(asset)).data["parameters"];
  } catch {
    return undefined;
  }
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
    // The card's provenance describes the current version; an older one's layout is not recorded.
    const current = asset.record.versions.at(-1)?.sha256 === version.sha256;
    const layout = current ? frameLayoutOf(await currentParameters(asset)) : undefined;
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
