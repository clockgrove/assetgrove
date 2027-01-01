import { checkSpecFields } from "../kind-schemas.ts";
import { IMAGE_SPEC_SCHEMA } from "../generators/spec-schema.ts";
import { checkSpecValues } from "../paths.ts";
import { declarer } from "../machine-identity.ts";
import { markTarget, targetOf } from "../spend.ts";
import { webpFrameMs } from "../image/webp.ts";
import { frameDurationMs, frameSize } from "../frames.ts";
import { parseOrigin } from "../origin.ts";
/**
 * The sheet import path: a raw contact sheet (from Assetgrove's own sheet generation, another tool
 * or hand work) becomes cleaned frames and a grouping proposal; an author-confirmed grouping then
 * becomes one strip, manifest and provenance per family in the target, with review pending.
 */
import {
  DIGITAL_SOURCE_TYPES,
  embedDigitalSourceType,
  readDigitalSourceType,
  metadataStep,
  sourceDeclaration,
  requireDeclared,
} from "../metadata.ts";
import type { DigitalSourceType } from "../metadata.ts";
import { InputError } from "../errors.ts";
import { touchedSides } from "../figure-room.ts";
import { licenseFields } from "../license.ts";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type Caller, collectCalls, concurrentCalls } from "../calls.ts";
import type { ApprovalGate } from "../approvals.ts";
import { commitTargetWrite, prepareSharedWrites } from "../handoff.ts";
import { unwrittenInPages, writeOrder } from "../handoff/shared-pages.ts";
import type { PreparedTargetWrite, TargetWrite, TargetWriteResult } from "../handoff.ts";
import type { PresetRegistry } from "../handoff/presets/index.ts";
import { drawDigits, textWidth } from "../image/digits.ts";
import {
  createRaster,
  decodeImage,
  encodePng,
  encodeReferencePng,
  getPixel,
  opaqueBox,
  setPixel,
  stripBounds,
  usedPalette,
} from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
import { applyStyle } from "../image/apply-style.ts";
import { rasterEngine } from "../transform/raster-engine.ts";
import { pixelHash, runOperation, runRecipe } from "../transform/run.ts";
import type { ImageItem, Recipe, TransformStep } from "../transform/types.ts";
import { sha256, sniffMediaType } from "../request.ts";
import { pixelRendering, resolveStyle } from "../style.ts";
import { artHeightBand, detectPixelGrid } from "../image/pixel-grid.ts";
import type { FittedArt } from "../image/pixel-grid.ts";
import { isCutOut, pixelFitReason, pixelGridReason } from "../postprocess.ts";
import type { PixelGridOutcome } from "../postprocess.ts";
import type { ResolvedStyle } from "../style.ts";
import type {
  AssetSpec,
  Box,
  CallRecord,
  EditableSource,
  FrameProvenance,
  Point,
  Provenance,
  Reason,
  SheetSource,
  Size,
  TargetProfile,
  Transform,
} from "../types.ts";
import { checkConfirmed, familyFrames, proposeGrouping } from "./group.ts";
import { partReference } from "../request.ts";
import { localImageAt, type LocalImage } from "../local-use.ts";
import { judgeBlobs } from "./blobs.ts";
import type { JudgedBlobs } from "./blobs.ts";
import { SliceError } from "./slice.ts";
import { frameChanges } from "./transforms.ts";
import type { FrameChanges } from "./transforms.ts";
import { measureFrame } from "./register.ts";
import { matteBackground } from "../animation/halo.ts";
import { animationQa } from "../animation/qa.ts";
import { choiceLoops, renderPreviews } from "../animation/run.ts";
import {
  importTemplate,
  renamedSpecFamily,
  templateWithoutCall,
  UNDECIDED,
} from "../animation/template-choice.ts";
import { splitStrip } from "../animation/strip.ts";
import { registrationPin, templatesFor, thresholdsFor } from "../animation/templates.ts";
import type { Facing } from "../animation/facing.ts";
import type { AnimationReport } from "../animation/types.ts";
import type { BlobKind, FamilyGroup, Grouping, MatteQuality, SliceOptions } from "./types.ts";
import type { ConfirmationRecord, LoadedReference, SourceRegion } from "../types.ts";
import { scoreIdentity } from "../identity.ts";
import type {
  CastMember,
  IdentityRecord,
  IdentityRecordCheck,
  IdentityScore,
  IdentitySettings,
} from "../identity.ts";
import { sourceRecord } from "../image/region.ts";

export const IMPORT_FILE = "import.json";
export const GROUPING_FILE = "grouping.json";
export const CONTACT_FILE = "contact.png";
export const PREVIEW_FILE = "preview.html";
/** Default bound on registration jitter, in frame pixels. */
export const DEFAULT_JITTER_BOUND_PX = 1;

export { applyStyle };

/**
 * The import half of the sheet path as a recipe over the transformation core: slice the sheet into
 * figures, then remove each figure's background to the style profile, under the given limits.
 */
export function sheetImportRecipe(slice: SliceOptions = {}, matte: MatteLimits = {}): Recipe {
  const params = JSON.parse(JSON.stringify(slice)) as Record<string, unknown>;
  return {
    name: "sheet-import",
    steps: [
      { op: "slice", params },
      matte.maxHaloFraction === undefined
        ? { op: "matte" }
        : { op: "matte", params: { maxHaloFraction: matte.maxHaloFraction } },
    ],
  };
}

/**
 * The limits of the matte's halo and leftover-background checks on the sheet path. The limit is a
 * person's policy for their target's style (a style whose figures carry a pale rim near the
 * sheet's background colour needs a wider one); unset, the matte's own default (0.5%) applies.
 */
export interface MatteLimits {
  /** The share of edge pixels (and of visible pixels) that may keep the background colour, 0..1. */
  maxHaloFraction?: number;
}

export interface ImportedFrame {
  /** 1-based frame number, reading order on the sheet. */
  id: number;
  /** The cleaned figure at sheet resolution, inside the import directory. */
  file: string;
  /**
   * The same crop of the sheet before background removal, inside the import directory: the holes
   * check shows it beside the cleaned figure.
   */
  source: string;
  cell: FrameProvenance["cell"];
  /** The crop's box on the sheet. */
  box: Box;
  background: string;
  transforms: Transform[];
  quality: MatteQuality;
  /**
   * The halo and leftover-background checks; under pixel rendering with an asked art height
   *, also `pixel-grid` and `pixel-fit`.
   */
  checks: Reason[];
}

/** The library family a mirrored sheet was flipped from. */
export interface MirrorSource {
  assetId: string;
  facing: Facing;
  sha256: string;
}

/** The rigged model a rendered sheet was drawn from, as `render-sprite` records it. */
export interface RenderSource {
  route: string;
  prompt: string;
  editableSource: EditableSource;
  camera: unknown;
  clip?: string;
  groundPoint: Point;
}

export interface ImportRecord {
  /** Real profile path for subsequent paid checks of this import. */
  target?: string;
  previewTransforms?: FrameChanges;
  origin?: import("../origin.ts").OriginRecord;
  digitalSourceType?: DigitalSourceType;
  sourceDeclaration?: import("../metadata.ts").SourceDeclaration;
  importId: string;
  createdAt: string;
  assetId: string;
  subject?: string;
  /** The asset spec's gait, for animation QA; the profile's `animation.gait` applies when unset. */
  gait?: string;
  /**
   * The motion template the asset spec declares for its `animationFamily`, by family, for
   * animation QA (a grouping family's own `template` wins).
   */
  templates?: Record<string, string>;
  /**
   * The template `generate-sheet`'s motion-template decision chose for the spec's family (or
   * `none`), by family: judged, not declared. The call itself is in `generation.calls`.
   */
  judgedTemplates?: Record<string, string>;
  /**
   * The asset spec's family, its target fields (`fields`) and its action and facing, when a spec
   * asked for the sheet. The family of that name written by `writeFamilies` carries the fields to
   * the target's templates, as a `pick` does, and takes the action and facing unless its confirmed
   * grouping names its own.
   */
  spec?: {
    animationFamily: string;
    fields?: Record<string, unknown>;
    action?: string;
    facing?: Facing;
    /**
     * The confirmed family the fields went to, set by `writeFamilies` when no family is named
     * `animationFamily` and the grouping has exactly one family with frames of its own.
     */
    writtenAs?: string;
  };
  /** Target fields from an `import --spec` sprite-strip spec; every family written carries them. */
  fields?: Record<string, unknown>;
  /**
   * Set by `fill-facings` when the sheet is the horizontal mirror of a library family: that
   * family's asset id, facing and strip sha256. `writeFamilies` records it in each written family's
   * provenance (`parameters.mirrorSource`).
   */
  mirrorSource?: MirrorSource;
  /**
   * Set by `fill-facings` when the sheet is a strip rendered from a rigged model: what
   * `render-sprite`'s provenance records. `writeFamilies` writes it into each written family's
   * provenance (no model, the route, the prompt, `editableSource`, and the camera, clip and ground
   * point as parameters).
   */
  render?: RenderSource;
  sheet: SheetSource & { region?: string; mask?: { path: string; sha256: string } };
  profile: TargetProfile;
  bibleVersion: string;
  style: ResolvedStyle;
  frame: Size;
  anchor: Point;
  /**
   * Under pixel rendering, the asked art height in art pixels: each frame's art was fitted
   * to it at import, one art pixel per image pixel, and every family is registered at scale 1.
   */
  artHeight?: number;
  durationMs?: number;
  slice: {
    mode: "grid" | "components";
    grid?: unknown;
    background: string;
    /**
     * The blobs slicing could not tell by area that a `sheet-blob` decision judged: each
     * blob's box on the sheet and what it is. Absent when the sheet had none or no caller judged.
     */
    blobs?: Array<{ box: Box; kind: BlobKind }>;
    /** Ambiguous blobs past the per-sheet limit, left to the area rule. */
    unjudged?: number;
  };
  frames: ImportedFrame[];
  /** Set when Assetgrove generated the sheet: the request that made it. */
  generation?: { prompt: string; parameters: Record<string, unknown>; calls: CallRecord[] };
  /**
   * The identity lock's score of the contact sheet, when scoring ran. `filtered` makes
   * `writeFamilies` refuse the sheet; the import itself is still written so the person sees why.
   */
  identity?: IdentityScore;
  /** The grouping proposal's and the identity score's calls. */
  calls: CallRecord[];
  /** The transformation steps (slice, matte) that made the frames from the sheet. */
  steps?: TransformStep[];
  written?: Array<{
    at: string;
    target: string;
    families: string[];
    files: string[];
    /**
     * Per family written, the imported frame ids its strip was made from, in strip order (a
     * mirrored family's are its source's).
     */
    frames: Record<string, number[]>;
    /** The spec family under another name in this write, retained across later writes. */
    renamedFamily?: string;
    /** The motion template the confirmed grouping declared for a family, by family. */
    templates?: Record<string, string>;
    /**
     * By family, the animation checks not run on the written strip because its template is
     * undecided (ground-contact, footprint-drift, loop-seam): pending until `animation-qa --import`
     * decides the template and runs them.
     */
    pending?: Record<string, string[]>;
    /**
     * By family whose frame size or frame time the grouping stated, the layout it was written at:
     * its frame, its anchor and its frame time (the import's when the grouping stated none).
     */
    layouts?: Record<string, { frame: Size; anchor: Point; durationMs?: number }>;
    /** By family whose grouping stated target fields, the family's own fields it was written with. */
    fields?: Record<string, Record<string, unknown>>;
  }>;
  /**
   * The common scale fitted on the first write, reused by every later write of this import so all
   * of an asset's families stay one size whatever grouping each write uses.
   */
  scale?: number;
}

/** Scoring a sheet's contact sheet against a character's identity record. */
export interface ImportIdentity {
  caller: Caller;
  record: IdentityRecord;
  references: LoadedReference[];
  settings: IdentitySettings;
  /** The whole cast, for the "cast" question. */
  cast?: CastMember[];
  /** An existing check of the record (run before the sheet was paid for), so none is run here. */
  recordCheck?: IdentityRecordCheck;
}

export interface ImportOptions {
  origin?: import("../origin.ts").OriginRecord;
  digitalSourceType?: DigitalSourceType;
  /** A declaration already made for the model this sheet was rendered from. */
  sourceDeclaration?: ImportRecord["sourceDeclaration"];
  sheet: Uint8Array;
  /** Recorded as the sheet's path in provenance. */
  sheetPath: string;
  /** Set when the sheet bytes are a region of the file at `sheetPath`. */
  sheetRegion?: SourceRegion;
  /** The sheet's mark, when a source option's suffix makes it local; a bible's is looked up. */
  local?: LocalImage;
  /** The model or tool that made the sheet, for example "image generator". */
  tool: string;
  assetId: string;
  subject?: string;
  /** The asset spec's gait, recorded for animation QA. */
  gait?: string;
  /** The motion templates the asset spec declares, by family, recorded for animation QA. */
  templates?: Record<string, string>;
  /** The motion templates a motion-template decision chose, by family, recorded for animation QA. */
  judgedTemplates?: Record<string, string>;
  /** The asset spec's family and target fields, recorded for `writeFamilies`. */
  spec?: ImportRecord["spec"];
  /** Target fields every family written carries, from an `import --spec` sprite-strip spec. */
  fields?: Record<string, unknown>;
  /** The library family the sheet mirrors, recorded as the import's `mirrorSource`. */
  mirrorSource?: MirrorSource;
  /** The model the sheet was rendered from, recorded as the import's `render`. */
  render?: RenderSource;
  profile: TargetProfile;
  /** The bible's palette backs a palette colour rule that names none; its version is recorded. */
  bible?: { version: string; palette?: string[] };
  importsDir: string;
  importId?: string;
  slice?: SliceOptions;
  /** The matte checks' limit; the matte's default when unset. */
  matte?: MatteLimits;
  /** Defaults to the profile's frame size. */
  frame?: Size;
  /** Defaults to the bottom centre of the frame. */
  anchor?: Point;
  /**
   * The asked art height in art pixels, under the profile's pixel rendering only: each
   * frame's art is fitted to it and judged by `pixel-grid` and `pixel-fit`, and families are
   * registered at scale 1. A whole number from 1 to the frame's height.
   */
  artHeight?: number;
  /** The frame time in ms; defaults to the profile's. A family's own overrides it. */
  durationMs?: number;
  /**
   * When given, each blob slicing cannot tell by area is judged by one `sheet-blob` decision
   * through this caller (src/sheet/blobs.ts) before the sheet is sliced; a clean sheet makes none.
   */
  blobs?: Caller;
  /** When given, a vision model proposes the grouping through this caller. */
  propose?: {
    call: Caller;
    hints?: string[];
    subjectDescription?: string;
    references?: LoadedReference[];
  };
  generation?: ImportRecord["generation"];
  /** When given and its mode is not "off", the contact sheet is scored against the identity lock. */
  identity?: ImportIdentity;
  now?: () => Date;
}

export function blit(dst: Raster, src: Raster, ox: number, oy: number): void {
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const px = getPixel(src, x, y);
      if (px[3] === 0) continue;
      const a = px[3] / 255;
      const under = getPixel(dst, ox + x, oy + y);
      setPixel(dst, ox + x, oy + y, [
        Math.round(px[0] * a + under[0] * (1 - a)),
        Math.round(px[1] * a + under[1] * (1 - a)),
        Math.round(px[2] * a + under[2] * (1 - a)),
        255,
      ]);
    }
  }
}

/**
 * A numbered contact sheet of the registered frames on a neutral backdrop, for the author and the
 * grouping model: each frame in its own cell with its number under it.
 */
export function contactSheet(frames: Raster[], ids: number[], frame: Size): Raster {
  const zoom = Math.max(1, Math.floor(128 / Math.max(frame.width, frame.height)));
  const cellW = frame.width * zoom + 8;
  const cellH = frame.height * zoom + 20;
  const columns = Math.min(8, Math.max(1, frames.length));
  const rows = Math.ceil(frames.length / columns);
  const out = createRaster(columns * cellW, rows * cellH);
  for (let i = 0; i < out.data.length; i += 4) out.data.set([236, 236, 236, 255], i);
  frames.forEach((f, i) => {
    const cx = (i % columns) * cellW;
    const cy = Math.floor(i / columns) * cellH;
    const scaled = createRaster(f.width * zoom, f.height * zoom);
    for (let y = 0; y < scaled.height; y++) {
      for (let x = 0; x < scaled.width; x++) {
        setPixel(scaled, x, y, getPixel(f, Math.floor(x / zoom), Math.floor(y / zoom)));
      }
    }
    blit(out, scaled, cx + 4, cy + 4);
    const label = String(ids[i]);
    drawDigits(
      out,
      label,
      cx + Math.floor((cellW - textWidth(label, 2)) / 2),
      cy + cellH - 14,
      2,
      [30, 30, 36, 255],
    );
  });
  return out;
}

function frameFile(id: number): string {
  return `frames/f${String(id).padStart(3, "0")}.png`;
}

/** The mark of an import's sheet, which every frame and view made from it keeps. */
function sheetLocal(options: ImportOptions): LocalImage | undefined {
  return options.local ?? localImageAt(options.sheetPath);
}

function sourceFile(id: number): string {
  return `frames/f${String(id).padStart(3, "0")}.source.png`;
}

/** The sheet's pixels inside `box`, as they were before background removal. */
function cropSheet(sheet: Raster, box: Box): Raster {
  const out = createRaster(box.width, box.height);
  for (let y = 0; y < box.height; y++) {
    const from = ((box.y + y) * sheet.width + box.x) * 4;
    out.data.set(sheet.data.subarray(from, from + box.width * 4), y * box.width * 4);
  }
  return out;
}

function defaultAnchor(frame: Size): Point {
  return { x: Math.floor(frame.width / 2), y: frame.height - 1 };
}

/**
 * Imports a sheet: slices it, removes the background to the style profile, checks every frame
 * for halos and leftover background, writes the cleaned frames, a numbered contact sheet of the
 * registered frames and a grouping proposal (`status: "proposed"`) into the import directory.
 */
export async function importSheet(
  options: ImportOptions,
): Promise<{ record: ImportRecord; importDir: string; grouping: Grouping }> {
  const now = options.now ?? (() => new Date());
  const { profile } = options;
  const maxHalo = options.matte?.maxHaloFraction;
  if (maxHalo !== undefined && !(maxHalo >= 0 && maxHalo <= 1)) {
    throw new InputError(
      `the matte limit --max-halo must be a fraction from 0 to 1, not ${maxHalo}`,
    );
  }
  const style = resolveStyle(profile.style, options.bible?.palette);
  const frame = options.frame ?? frameSize(undefined, profile);
  const anchor = options.anchor ?? defaultAnchor(frame);
  const asked = pixelRendering(profile.style) ? options.artHeight : undefined;
  if (asked !== undefined && (!Number.isInteger(asked) || asked < 1 || asked > frame.height))
    throw new InputError(
      `the asked art height ${asked} must be a whole number from 1 to the frame height ${frame.height}`,
    );
  let raster: Raster;
  try {
    raster = rasterEngine.decode(options.sheet);
  } catch (error) {
    throw new InputError(
      `cannot decode the sheet ${options.sheetPath}: ${(error as Error).message}`,
      {
        cause: error,
      },
    );
  }
  const origin = options.origin === undefined ? undefined : parseOrigin(options.origin);
  // A crop carries no metadata: a region's embedded source type is the whole file's.
  const embedded = options.sheetRegion
    ? options.sheetRegion.digitalSourceType
    : readDigitalSourceType(options.sheet, sniffMediaType(options.sheet));
  const declaration =
    options.sourceDeclaration ??
    (options.digitalSourceType === undefined
      ? undefined
      : sourceDeclaration(options.digitalSourceType, declarer()));
  const digitalSourceType = options.generation?.calls.some((c) => c.operation !== "vision")
    ? DIGITAL_SOURCE_TYPES.generated
    : (embedded ??
      declaration?.value ??
      (origin?.kind === "human-made"
        ? DIGITAL_SOURCE_TYPES.human
        : DIGITAL_SOURCE_TYPES.undeclared));
  const generated = options.generation?.calls.some((c) => c.operation === "sheet");
  const sourceAlpha = generated ? isCutOut(raster) : undefined;
  const sheetItem: ImageItem = {
    name: "sheet",
    raster,
    mediaType: "image/png",
    meta: {},
    ...(sourceAlpha !== undefined && { sourceAlpha }),
    digitalSourceType,
  };
  const importId =
    options.importId ??
    `${now().toISOString().replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`;
  const importDir = resolve(options.importsDir, importId);
  const calls: CallRecord[] = [];
  let slice = options.slice ?? {};
  let blobs: JudgedBlobs | undefined;
  if (options.blobs) {
    const judging = options.blobs;
    blobs = await collectCalls(calls, () =>
      judgeBlobs(
        judging,
        raster,
        slice,
        options.subject ?? options.assetId,
        sheetLocal(options),
        sourceAlpha,
      ),
    );
    if (blobs.verdicts.length > 0) slice = { ...slice, blobs: blobs.verdicts };
  }
  let ran: ReturnType<typeof runRecipe>;
  try {
    ran = runRecipe(sheetImportRecipe(slice, options.matte), [sheetItem], { style });
    if (options.generation) {
      const problems = ran.items.flatMap(({ raster: image, meta }) => {
        const { box, frame } = meta as { box: Box; frame: number };
        const sides = touchedSides(image, box, raster);
        return sides.length ? [`frame ${frame} touches the sheet edge (${sides.join(", ")})`] : [];
      });
      if (problems.length) {
        throw new SliceError(ran.items.length, slice.count ?? ran.items.length, problems);
      }
    }
  } catch (error) {
    // A generated sheet was paid for: keep it and how it was made, so it can be imported by hand.
    if (error instanceof SliceError && options.generation) {
      // The sheet-blob decisions made before the refusal are kept with it, as the import keeps them.
      const blobCalls = [...calls];
      await keepRefusedSheet(
        importDir,
        { ...options, slice },
        digitalSourceType,
        error,
        now,
        blobCalls,
      );
    }
    throw error;
  }
  const slicing = ran.steps[0]?.report as {
    mode: "grid" | "components";
    grid?: unknown;
    background: string;
  };

  await mkdir(join(importDir, "frames"), { recursive: true });

  const fitted = asked === undefined ? undefined : fitSheetFrames(ran.items, asked, frame, style);

  const sheetSha = sha256(options.sheet);
  const frames: ImportedFrame[] = [];
  const cleaned: ImageItem[] = [];
  for (const item of fitted?.items ?? ran.items) {
    const meta = item.meta as Pick<ImportedFrame, "cell" | "box" | "background" | "transforms"> & {
      frame: number;
      quality: MatteQuality;
      checks: Reason[];
    };
    const file = frameFile(meta.frame);
    await writeFile(
      join(importDir, file),
      embedDigitalSourceType(encodePng(item.raster), "image/png", digitalSourceType),
    );
    const source = sourceFile(meta.frame);
    await writeFile(
      join(importDir, source),
      embedDigitalSourceType(
        encodePng(cropSheet(raster, meta.box)),
        "image/png",
        digitalSourceType,
      ),
    );
    cleaned.push(item);
    frames.push({
      id: meta.frame,
      file,
      source,
      cell: meta.cell,
      box: meta.box,
      background: meta.background,
      // The matte's transforms start with the slicing ones.
      transforms: meta.transforms,
      quality: meta.quality,
      checks: meta.checks,
    });
  }

  // Fitted pixel art is previewed as write-families places it, at scale 1; a frame that failed
  // pixel-fit (art larger than the frame, say) may not show at scale 1, so a sheet with one is
  // previewed at the fitted scale and its refusal reasons are kept in the record.
  const atScale1 =
    asked !== undefined &&
    cleaned.every((item) =>
      (item.meta["checks"] as Reason[]).every((c) => c.check !== "pixel-fit" || c.passed),
    );
  const preview = runOperation(
    cleaned,
    { op: "register", params: { frame, anchor, ...(atScale1 && { scale: 1 }) } },
    { style },
  );
  const styled = runOperation(preview.items, { op: "apply-style" }, { style });
  const ids = frames.map((f) => f.id);
  const contactRaster = contactSheet(
    styled.items.map((i) => i.raster),
    ids,
    frame,
  );
  const markedContact = (encode: typeof encodePng) =>
    embedDigitalSourceType(encode(contactRaster), "image/png", digitalSourceType);
  await writeFile(join(importDir, CONTACT_FILE), markedContact(encodePng));

  const record: ImportRecord = {
    ...(origin && { origin }),
    digitalSourceType,
    ...(declaration && { sourceDeclaration: declaration }),
    importId,
    createdAt: now().toISOString(),
    assetId: options.assetId,
    ...(options.subject !== undefined && { subject: options.subject }),
    ...(options.gait !== undefined && { gait: options.gait }),
    ...(options.templates !== undefined && { templates: options.templates }),
    ...(options.judgedTemplates !== undefined && { judgedTemplates: options.judgedTemplates }),
    ...(options.spec !== undefined && { spec: options.spec }),
    ...(options.fields !== undefined && { fields: options.fields }),
    ...(options.mirrorSource !== undefined && { mirrorSource: options.mirrorSource }),
    ...(options.render !== undefined && { render: options.render }),
    sheet: {
      path: options.sheetPath,
      ...sourceRecord({
        sha256: sheetSha,
        mediaType: sniffMediaType(options.sheet),
        region: options.sheetRegion,
      }),
      tool: options.tool,
      ...(sheetLocal(options) && { use: "local" as const }),
    },
    profile,
    bibleVersion: options.bible?.version ?? "none",
    style,
    frame,
    anchor,
    ...(asked !== undefined && { artHeight: asked }),
    ...((options.durationMs ?? profile.frames?.durationMs) !== undefined && {
      durationMs: options.durationMs ?? profile.frames?.durationMs,
    }),
    slice: {
      mode: slicing.mode,
      ...(slicing.grid !== undefined && { grid: slicing.grid }),
      background: slicing.background,
      ...(blobs && blobs.judged.length > 0 && { blobs: blobs.judged }),
      ...(blobs && blobs.unjudged > 0 && { unjudged: blobs.unjudged }),
    },
    frames,
    previewTransforms: frameChanges(
      frames,
      preview.items.map((item) => item.meta["transforms"] as Transform[]),
      style.edges,
      true,
    ),
    steps: [
      ...ran.steps,
      ...(fitted ? [fitted.step] : []),
      ...cleaned.map((item) => metadataStep(digitalSourceType, [pixelHash(item.raster)])),
      metadataStep(digitalSourceType, [pixelHash(contactRaster)]),
    ],
    ...(options.generation !== undefined && { generation: options.generation }),
    calls: [],
  };

  // Paid calls hash the original marked encoding. Manual imports only need the disk copy.
  let reference: LoadedReference | undefined;
  function contactRef(): LoadedReference {
    if (!reference) {
      const bytes = markedContact(encodeReferencePng);
      reference = partReference(
        { role: "contact sheet", path: CONTACT_FILE, bytes },
        { local: sheetLocal(options) },
      );
    }
    return reference;
  }
  const grouped = (): Grouping => ({
    status: "proposed",
    families: [],
    unassigned: ids,
    notes: "No vision proposal was made; group the frames by hand.",
  });
  const { identity: scored, propose } = options;
  let grouping = grouped();
  // Identity then grouping: concurrent, with `calls` still in that order.
  await collectCalls(calls, () =>
    concurrentCalls([
      async () => {
        if (scored && scored.settings.mode !== "off") {
          const { caller, record: lock, references, settings, cast, recordCheck } = scored;
          record.identity = await scoreIdentity({
            caller,
            record: lock,
            references,
            candidate: contactRef(),
            describe: `a numbered contact sheet of ${ids.length} frames of one character${options.spec?.animationFamily ? `, from its "${options.spec.animationFamily}" animation` : ""}`,
            settings,
            edges: style.edges,
            ...(cast && { cast }),
            ...(recordCheck && { recordCheck }),
          });
        }
      },
      async () => {
        if (propose)
          grouping = await proposeGrouping(propose.call, contactRef(), propose.references ?? [], {
            frameIds: ids,
            subject: options.subject ?? options.assetId,
            ...(propose.subjectDescription !== undefined && {
              subjectDescription: propose.subjectDescription,
            }),
            ...(propose.hints !== undefined && { hints: propose.hints }),
            referenceRoles: (propose.references ?? []).map((r) => r.role),
          });
      },
    ]),
  );
  record.calls = calls;
  await writeFile(join(importDir, GROUPING_FILE), `${JSON.stringify(grouping, null, 2)}\n`);
  await writeImport(importDir, record);
  return { record, importDir, grouping };
}

/**
 * Fits each matted frame of a pixel-rendered sheet to the asked art height, as a still's
 * art is: `fit-art` recovers a grid left in the art and resamples art finer than asked onto the
 * asked grid, by one factor for the whole sheet from its tallest frame, so the frames keep their
 * relative sizes. Each frame then carries `pixel-grid` and `pixel-fit` beside its matte checks:
 * art coarser than asked, too tall with no grid to resample on, or larger than the frame fails
 * `pixel-fit` naming its size and the asked one, and `writeFamilies` refuses it.
 */
function fitSheetFrames(
  items: ImageItem[],
  asked: number,
  frame: Size,
  style: ResolvedStyle,
): { items: ImageItem[]; step: TransformStep } {
  const fit = runOperation(items, { op: "fit-art", params: { height: asked } }, { style });
  const perInput = (fit.step.report?.["perInput"] ?? []) as FittedArt[];
  const band = artHeightBand(asked);
  const checked = fit.items.map((item, i): ImageItem => {
    const fitted = perInput[i] as FittedArt;
    const box = opaqueBox(item.raster);
    const art = { width: box?.width ?? 0, height: box?.height ?? 0 };
    // A grid found in the fitted art means art pixels larger than one image pixel are left.
    const again = detectPixelGrid(item.raster);
    const outcome: PixelGridOutcome = {
      frames: [
        {
          id: item.meta["frame"] as number,
          ...(fitted.regrid
            ? { grid: fitted.regrid }
            : again.grid
              ? {}
              : { reason: again.reason, ...(again.rejected && { rejected: true as const }) }),
          recovered: fitted.regrid !== undefined,
          art,
          ...(again.grid && { left: again.grid }),
        },
      ],
      asked: { height: asked, band },
      frame,
      art,
    };
    return {
      ...item,
      meta: {
        ...item.meta,
        transforms: [
          ...((item.meta["transforms"] as Transform[] | undefined) ?? []),
          {
            op: "fit-art",
            height: asked,
            factor: fit.step.report?.["factor"] ?? null,
            from: fitted.from,
            to: fitted.to,
            ...(fitted.regrid && { regrid: fitted.regrid }),
          },
        ],
        checks: [
          ...((item.meta["checks"] as Reason[] | undefined) ?? []),
          pixelGridReason(outcome),
          pixelFitReason(outcome),
        ],
      },
    };
  });
  return { items: checked, step: fit.step };
}

/** The generated sheet a slice refused, and its record, written beside the would-be import. */
export const REFUSED_SHEET_RECORD = "sheet.json";

async function keepRefusedSheet(
  importDir: string,
  options: ImportOptions,
  digitalSourceType: DigitalSourceType,
  error: SliceError,
  now: () => Date,
  calls: CallRecord[],
): Promise<void> {
  const mediaType = sniffMediaType(options.sheet);
  const file = `sheet.${mediaType.split("/")[1] ?? "bin"}`;
  await mkdir(importDir, { recursive: true });
  await writeFile(
    join(importDir, file),
    embedDigitalSourceType(options.sheet, mediaType, digitalSourceType),
  );
  const record = {
    createdAt: now().toISOString(),
    assetId: options.assetId,
    file,
    sheet: {
      path: options.sheetPath,
      ...sourceRecord({ sha256: sha256(options.sheet), mediaType, region: options.sheetRegion }),
      tool: options.tool,
      ...(sheetLocal(options) && { use: "local" as const }),
    },
    digitalSourceType,
    generation: options.generation,
    calls,
    costUsd: [...(options.generation?.calls ?? []), ...calls].reduce(
      (sum, c) => sum + (c.costUsd ?? 0),
      0,
    ),
    slice: {
      params: options.slice ?? {},
      found: error.found,
      expected: error.expected,
      problems: error.problems,
    },
  };
  await writeFile(join(importDir, REFUSED_SHEET_RECORD), `${JSON.stringify(record, null, 2)}\n`);
  error.kept = join(importDir, file);
  error.message += `. The generated sheet is kept at ${error.kept}, with its generation record in ${join(importDir, REFUSED_SHEET_RECORD)}`;
}

export async function writeImport(importDir: string, record: ImportRecord): Promise<void> {
  const target = targetOf(record.profile) ?? record.target;
  await writeFile(
    join(importDir, IMPORT_FILE),
    `${JSON.stringify({ ...record, target }, null, 2)}\n`,
  );
}

export async function readImport(importDir: string): Promise<ImportRecord> {
  const record = JSON.parse(await readFile(join(importDir, IMPORT_FILE), "utf8")) as ImportRecord;
  if (record.target) markTarget(record.profile, record.target);
  return record;
}

/**
 * The frame, anchor and frame time a family was last written at: the layout its grouping stated
 * (`written[].layouts`), else the import's.
 */
export function familyLayout(
  record: ImportRecord,
  family: string,
): { frame: Size; anchor: Point; durationMs?: number } {
  const layouts = (record.written ?? []).findLast((w) => w.families.includes(family))?.layouts;
  return layouts !== undefined && Object.hasOwn(layouts, family)
    ? (layouts[family] as { frame: Size; anchor: Point; durationMs?: number })
    : record;
}

/** The fields a family was last written with (`written[].fields`); none when it stated none. */
export function writtenFields(
  record: ImportRecord,
  family: string,
): Record<string, unknown> | undefined {
  const fields = (record.written ?? []).findLast((w) => w.families.includes(family))?.fields;
  return fields !== undefined && Object.hasOwn(fields, family) ? fields[family] : undefined;
}

/** The import's fields and the grouping family's own, the family's own winning; undefined when empty. */
export function familyFieldsOf(
  record: ImportRecord,
  own: FamilyGroup["fields"],
): Record<string, unknown> | undefined {
  const merged = { ...record.fields, ...own };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * The spec and output fields one family of an import hands off with, for its strip of `count`
 * frames: the frames and anchor, the union of the frames' visible boxes, the palette colours the
 * strip uses and the registration jitter. `writeFamilies` writes each family with them, and
 * `library adopt` renders a family's hand-off again from them for a hand-edited strip.
 */
export function familyHandoff(
  record: ImportRecord,
  family: string,
  strip: Raster,
  count: number,
  jitterPx: number,
  facing?: { action: string; facing: Facing },
  layout: { frame: Size; anchor: Point; durationMs?: number } = record,
  own?: Record<string, unknown>,
): { spec: AssetSpec; fields: Record<string, unknown> } {
  const { style } = record;
  const { frame, anchor, durationMs } = layout;
  const union = stripBounds(strip, frame, count, style.alpha.threshold);
  if (!union) throw new InputError(`family ${family} has no visible pixel`);
  // The requesting spec's own values belong to the family it asked for.
  const asked =
    record.spec !== undefined && (record.spec.writtenAs ?? record.spec.animationFamily) === family
      ? record.spec
      : undefined;
  const faced =
    facing ??
    (asked?.action !== undefined && asked.facing !== undefined
      ? { action: asked.action, facing: asked.facing }
      : undefined);
  const specFields = { ...record.fields, ...asked?.fields, ...own };
  const spec: AssetSpec = {
    kind: "sprite-strip",
    assetId: record.assetId,
    ...(record.subject !== undefined && { subject: record.subject }),
    ...(record.gait !== undefined && { gait: record.gait }),
    animationFamily: family,
    ...(faced && { action: faced.action, facing: faced.facing }),
    // The import's, the requesting spec's and the family's own target fields, in that order.
    ...(Object.keys(specFields).length > 0 && { fields: specFields }),
    frames: {
      count,
      width: frame.width,
      height: frame.height,
      ...(durationMs !== undefined && { durationMs }),
    },
    anchor,
  };
  const fields = {
    frames: spec.frames,
    anchor,
    bounds: union,
    ...(style.color.rule === "palette" && {
      palette: usedPalette(strip, style.color.palette),
    }),
    jitterPx,
  };
  return { spec, fields };
}

/**
 * The spec a family of a sheet generated for `spec` hands off with, as `familyHandoff` builds it,
 * with the values only known once the sheet is sliced (the family's name, frames and anchor)
 * standing in. `generate-sheet` checks the layout against it before the sheet is paid for. The
 * requesting spec's target fields count as set: they go to the family it asked for.
 */
function familyHandoffStandIn(spec: AssetSpec, profile: TargetProfile): AssetSpec {
  return {
    kind: "sprite-strip",
    assetId: spec.assetId,
    ...(spec.subject !== undefined && { subject: spec.subject }),
    ...(spec.gait !== undefined && { gait: spec.gait }),
    animationFamily: spec.animationFamily ?? "family",
    ...(spec.action !== undefined &&
      spec.facing !== undefined && { action: spec.action, facing: spec.facing }),
    ...(spec.fields !== undefined && { fields: spec.fields }),
    frames: {
      count: 1,
      ...frameSize(undefined, profile),
      ...(profile.frames?.durationMs !== undefined && { durationMs: profile.frames.durationMs }),
    },
    anchor: { x: 0, y: 0 },
  };
}

/** Carry template inputs through the same fields map that familyHandoff renders.
 * Family geometry and names come from slicing, never from the original sheet. */
export function familyFields(spec: AssetSpec, profile: TargetProfile, reads = new Set<string>()) {
  const family = familyHandoffStandIn(spec, profile);
  checkSpecValues(profile, family, () => {}, reads);
  const extra = Object.entries(spec).filter(
    ([key]) => reads.has(key) && !Object.hasOwn(family, key),
  );
  return extra.length ? { ...spec.fields, ...Object.fromEntries(extra) } : spec.fields;
}

/** Before generation, check both the original keys and the values the family will hand off. */
export function checkFamilySpec(spec: AssetSpec, profile: TargetProfile): void {
  const reads = new Set<string>();
  const fields = familyFields(spec, profile, reads);
  checkSpecValues(profile, { ...familyHandoffStandIn(spec, profile), fields });
  checkSpecFields(spec, profile, IMAGE_SPEC_SCHEMA, reads);
  if (!IMAGE_SPEC_SCHEMA.shape.description.safeParse(spec.description).success)
    throw new InputError("spec.description must be nonempty text");
}

export interface WriteFamiliesOptions {
  importDir: string;
  /** The author's confirmed grouping (the parsed `grouping.json`). */
  grouping: unknown;
  targetDir: string;
  jitterBoundPx?: number;
  now?: () => Date;
  /** How the profile's validator is approved; the developer settings with no prompt when absent. */
  gate?: ApprovalGate;
  /** The presets the profile's `handoff` list chooses among; core's when absent. */
  registry?: PresetRegistry;
  /** The person's confirmation of the write, recorded with each family's version. */
  confirmation?: ConfirmationRecord;
}

export interface WrittenFamily {
  transforms: FrameChanges;
  name: string;
  frames: number[];
  mirrored: boolean;
  jitterPx: number;
  result: TargetWriteResult;
  /** The motion-template and loop and continuity checks on the written strip (pixels only). */
  animation: AnimationReport;
  /**
   * Set when the requesting spec's target fields went to this family although its name is not the
   * spec's `animationFamily`: why (it is the grouping's one family with frames of its own).
   */
  fieldsNote?: string;
  /** The onion-skin sheet and the looping preview, in the import's preview directory. */
  onionPath: string;
  loopPreviewPath: string;
}

/**
 * The confirmed family that receives the requesting spec's target fields (atlas slot, labels,
 * semantics): the one named the spec's `animationFamily`; else, when the grouping has exactly one
 * family with frames of its own, that one, with a note saying so. Any other grouping is refused,
 * naming its families, so a manifest never loses its target fields silently. Sets
 * `record.spec.writtenAs` when the fields go to another name. Undefined without a spec.
 */
export function specFamilyOf(
  record: ImportRecord,
  grouping: Grouping,
): { name: string; note?: string } | undefined {
  const spec = record.spec;
  if (spec === undefined) return undefined;
  const names = grouping.families.map((f) => f.name);
  if (names.includes(spec.animationFamily)) {
    delete spec.writtenAs;
    return { name: spec.animationFamily };
  }
  const name = renamedSpecFamily(record, grouping);
  if (name !== undefined) {
    spec.writtenAs = name;
    return {
      name,
      note: `the spec asked for family "${spec.animationFamily}" and no confirmed family has that name, so its target fields go to "${name}", the grouping's one family with frames of its own`,
    };
  }
  throw new InputError(
    `refused: the spec asked for family "${spec.animationFamily}", and no confirmed family has that name; ` +
      `the confirmed families are ${names.map((n) => `"${n}"`).join(", ") || "none"}. ` +
      `Rename the family the spec asked for to "${spec.animationFamily}" in grouping.json, so its target fields (${Object.keys(spec.fields ?? {}).join(", ") || "none"}) are written with it`,
  );
}

/**
 * Writes each family of an author-confirmed grouping into the target: frames registered to one
 * anchor and one common scale, checked against the jitter bound and the matte checks, as one strip
 * with its manifest and per-frame provenance, review pending. Refuses before writing anything when
 * the grouping is not confirmed or any family fails a check.
 */
export async function writeFamilies(
  options: WriteFamiliesOptions,
): Promise<{ families: WrittenFamily[]; previewPath: string }> {
  const now = options.now ?? (() => new Date());
  const bound = options.jitterBoundPx ?? DEFAULT_JITTER_BOUND_PX;
  const record = await readImport(options.importDir);
  if (record.identity?.filtered) {
    throw new InputError(
      `refused: the identity lock filtered this sheet: ${record.identity.reason}`,
    );
  }
  const ids = record.frames.map((f) => f.id);
  const grouping = checkConfirmed(options.grouping, ids);
  // The profile's motion templates and thresholds, and each family's declared template, are
  // checked before anything is written. Writing makes no call: a family no grouping or spec
  // declares a template for, no template is named for and no recorded decision (generate-sheet's)
  // chose one for, is undecided (animation-qa decides it).
  const templates = templatesFor(record.profile);
  thresholdsFor(record.profile);
  const specFamily = specFamilyOf(record, grouping);
  const renamedFamily = record.spec ? record.spec.writtenAs : renamedSpecFamily(record, grouping);
  const choices = new Map(
    grouping.families.map((f) => {
      webpFrameMs(frameDurationMs(f.durationMs === undefined ? record : f, record.profile));
      const { template, judgedTemplate } = importTemplate(
        record,
        f.name,
        f.template,
        renamedFamily,
      );
      return [f.name, templateWithoutCall(f.name, templates, template, judgedTemplate)] as const;
    }),
  );
  const byId = new Map(record.frames.map((f) => [f.id, f]));

  const failedMatte = record.frames.filter((f) => f.checks.some((c) => !c.passed));
  const plan = grouping.families.map((family) => ({
    family,
    ...familyFrames(grouping, family.name),
  }));
  const used = new Set(plan.flatMap((p) => p.frames));
  const badUsed = failedMatte.filter((f) => used.has(f.id));
  if (badUsed.length > 0) {
    throw new InputError(
      `refused: frames ${badUsed.map((f) => f.id).join(", ")} failed their checks: ` +
        badUsed
          .flatMap((f) => f.checks.filter((c) => !c.passed).map((c) => `${f.id}: ${c.reason}`))
          .join("; "),
    );
  }

  const images = new Map<number, Raster>();
  const frameOrigins = new Map<number, DigitalSourceType>();
  for (const id of used) {
    const f = byId.get(id) as ImportedFrame;
    const bytes = new Uint8Array(await readFile(join(options.importDir, f.file)));
    images.set(id, decodeImage(bytes));
    frameOrigins.set(
      id,
      readDigitalSourceType(bytes, "image/png") ??
        record.digitalSourceType ??
        DIGITAL_SOURCE_TYPES.undeclared,
    );
  }
  for (const origin of frameOrigins.values()) requireDeclared(origin);
  const style = record.style;
  const flipSteps = new Map<string, TransformStep>();
  const prepared = plan.map((p) => {
    // A family that states its anchor was registered on its sheet: each crop goes back where its
    // cell drew it, the cell being the family's frame, so nothing is moved or rescaled.
    const stated = p.family.frame && p.family.anchor ? p.family.frame : undefined;
    const placed: Transform[][] = [];
    const cellImage = (id: number): Raster => {
      const raster = images.get(id) as Raster;
      if (!stated) return raster;
      const { cell, box } = byId.get(id) as ImportedFrame;
      if (cell.box.width !== stated.width || cell.box.height !== stated.height)
        throw new InputError(
          `refused: family "${p.family.name}" states an anchor, so its cells must be its ${stated.width}x${stated.height} frame; frame ${id}'s cell is ${cell.box.width}x${cell.box.height}`,
        );
      const offset = { x: box.x - cell.box.x, y: box.y - cell.box.y };
      const out = createRaster(stated.width, stated.height);
      for (let y = 0; y < raster.height; y++)
        for (let x = 0; x < raster.width; x++) {
          const at = { x: x + offset.x, y: y + offset.y };
          if (at.x >= 0 && at.y >= 0 && at.x < out.width && at.y < out.height)
            setPixel(out, at.x, at.y, getPixel(raster, x, y));
        }
      placed.push([
        {
          op: "place",
          offset,
          frame: { ...stated },
          anchor: { ...(p.family.anchor as Point) },
        },
      ]);
      return out;
    };
    let items = p.frames.map(
      (id): ImageItem => ({
        name: `f${String(id).padStart(3, "0")}`,
        raster: cellImage(id),
        mediaType: "image/png",
        meta: {},
        digitalSourceType:
          frameOrigins.get(id) ?? record.digitalSourceType ?? DIGITAL_SOURCE_TYPES.undeclared,
      }),
    );
    if (p.mirrored) {
      const flipped = runOperation(items, { op: "flip" }, { style });
      flipSteps.set(p.family.name, flipped.step);
      items = flipped.items;
    }
    // Each family is pinned by the point its footprint rule keeps still: a planted family's feet, a
    // moving family's centre of mass.
    const pin = registrationPin(choices.get(p.family.name)?.template, record.profile, record.gait);
    return { ...p, items, pin, placed };
  });

  // Families whose frame the grouping states are registered alone at scale 1; the rest share one
  // registration, one anchor and one common scale. Pixel art fitted to its asked art height
  // is placed one art pixel per frame pixel: scale 1, with no per-family normalisation.
  const pixelArt = record.artHeight !== undefined;
  const shared = prepared.filter((p) => p.family.frame === undefined);
  const sharedRegistration =
    shared.length === 0
      ? undefined
      : runOperation(
          shared.flatMap((p) => p.items),
          {
            op: "register",
            params: {
              frame: record.frame,
              anchor: record.anchor,
              ...(!pixelArt && {
                families: shared.flatMap((p) => p.items.map(() => p.family.name)),
              }),
              pins: shared.flatMap((p) => p.items.map(() => p.pin)),
              ...(pixelArt ? { scale: 1 } : record.scale !== undefined && { scale: record.scale }),
            },
          },
          { style },
        );
  const commonScale =
    sharedRegistration && (sharedRegistration.step.report as { scale: number }).scale;
  // Visible pixels of a raster, in its rows from `from` down.
  const visiblePixels = (r: Raster, from = 0) => {
    let n = 0;
    for (let i = from * r.width * 4 + 3; i < r.data.length; i += 4)
      if ((r.data[i] as number) > 0) n++;
    return n;
  };
  // Pixel art is never shrunk to fit: a frame its placement at scale 1 would clip is refused.
  if (pixelArt && sharedRegistration) {
    const sources = shared.flatMap((p) => p.items.map((item, i) => ({ item, id: p.frames[i] })));
    const clipped = sources.filter(
      ({ item }, i) =>
        visiblePixels((sharedRegistration.items[i] as ImageItem).raster) <
        visiblePixels(item.raster),
    );
    if (clipped.length > 0)
      throw new InputError(
        `refused: frames ${clipped.map((c) => c.id).join(", ")} do not fit the ${record.frame.width}x${record.frame.height} frame at scale 1, and pixel art is not shrunk`,
      );
  }

  let cursor = 0;
  const staged = prepared.map((p) => {
    const sized = p.family.frame;
    const layout = {
      frame: sized ?? record.frame,
      anchor: sized ? (p.family.anchor ?? defaultAnchor(sized)) : record.anchor,
      durationMs: p.family.durationMs ?? record.durationMs,
    };
    let result = sharedRegistration;
    let offset = cursor;
    if (sized) {
      // A strip whose cells are already its stated frame is kept as drawn, its feet moved onto the
      // anchor; any other is pinned to the anchor, and kept as drawn instead when the pinning's
      // whole-pixel shift would clip it. Kept as drawn, only faint rows under the feet may leave
      // the frame, so that placement is judged by its opaque pixels.
      const register = (asDrawn: boolean) =>
        runOperation(
          p.items,
          {
            op: "register",
            params: {
              frame: sized,
              anchor: layout.anchor,
              pins: p.items.map(() => p.pin),
              scale: 1,
              ...(asDrawn && { asDrawn }),
            },
          },
          { style },
        );
      // Kept as drawn, the family moves down by its smallest gutter under the feet, so those faint
      // rows of each cell may leave the frame; every other visible pixel must stay.
      const gutter = Math.min(
        ...p.items.map((i) => i.raster.height - 1 - (measureFrame(i.raster)?.baseline ?? -1)),
      );
      const visible = (items: ImageItem[]) =>
        items.reduce((n, i) => n + visiblePixels(i.raster), 0);
      const underFeet = p.items.reduce(
        (n, i) => n + visiblePixels(i.raster, i.raster.height - gutter),
        0,
      );
      const kept = (r: ReturnType<typeof register>, asDrawn: boolean) =>
        visible(r.items) >= visible(p.items) - (asDrawn ? underFeet : 0);
      const cellsAreFrame = p.items.every(
        (i) => i.raster.width === sized.width && i.raster.height === sized.height,
      );
      let asDrawn = cellsAreFrame;
      // A family registered on its sheet keeps its feet where they were drawn: the seat is its own
      // baseline, so the placement moves nothing.
      if (p.family.anchor && cellsAreFrame) {
        result = runOperation(
          p.items,
          {
            op: "register",
            params: {
              frame: sized,
              anchor: { x: layout.anchor.x, y: sized.height - 1 - gutter },
              pins: p.items.map(() => p.pin),
              scale: 1,
              asDrawn: true,
            },
          },
          { style },
        );
      } else result = register(asDrawn);
      if (!asDrawn && !kept(result, false)) {
        asDrawn = true;
        result = register(true);
      }
      offset = 0;
      if (!kept(result, asDrawn)) {
        throw new InputError(
          `refused: family "${p.family.name}" does not fit its ${sized.width}x${sized.height} frame at scale 1`,
        );
      }
    } else {
      cursor += p.frames.length;
    }
    const registration = result as NonNullable<typeof result>;
    const registered = registration.items.slice(offset, offset + p.frames.length).map((item) => ({
      item,
      transforms: item.meta["transforms"] as Transform[],
      jitterPx: item.meta["jitterPx"] as number,
    }));
    const jitterPx = Math.max(...registered.map((r) => r.jitterPx));
    return { ...p, registered, jitterPx, layout, step: registration.step };
  });
  // A family on its stated anchor is kept as its sheet drew it: nothing registered it, so its
  // jitter is the drawn motion, recorded but not held to the bound.
  const jittery = staged.filter((s) => s.jitterPx > bound && !s.family.anchor);
  if (jittery.length > 0) {
    throw new InputError(
      `refused: registration jitter over the ${bound} px bound in ` +
        jittery.map((s) => `${s.family.name} (${s.jitterPx.toFixed(2)} px)`).join(", "),
    );
  }

  const generationCalls = record.generation?.calls ?? [];
  const calls = [...generationCalls, ...record.calls];
  const unique = <T>(values: T[]) => [...new Set(values)];
  const at = now().toISOString();
  const written: WrittenFamily[] = [];
  const previews: Parameters<typeof previewHtml>[0] = [];
  await mkdir(join(options.importDir, "preview"), { recursive: true });

  const pending: Array<{
    s: (typeof staged)[number];
    count: number;
    bytes: Uint8Array;
    strip: Raster;
    digitalSourceType: DigitalSourceType;
    write: TargetWrite;
  }> = [];
  for (const s of staged) {
    const count = s.registered.length;
    const styled = runOperation(
      s.registered.map((r) => r.item),
      { op: "apply-style" },
      { style },
    );
    const joined = runOperation(
      styled.items,
      { op: "join", params: { name: s.family.name } },
      {
        style,
      },
    );
    // This family's own flip only; register runs over every family's frames at once.
    const flip = flipSteps.get(s.family.name);
    const familySteps = [...(flip ? [flip] : []), s.step, styled.step, joined.step];
    const strip = (joined.items[0] as ImageItem).raster;
    const frameProvenance: FrameProvenance[] = [];
    s.registered.forEach((r, i) => {
      const id = s.frames[i] as number;
      const source = byId.get(id) as ImportedFrame;
      const styleSteps: Transform[] = [];
      if (style.alpha.mode === "binary") {
        styleSteps.push({ op: "binarize", threshold: style.alpha.threshold });
      }
      if (style.color.rule === "palette") {
        styleSteps.push({ op: "quantize", palette: style.color.palette });
      }
      frameProvenance.push({
        index: i,
        frame: id,
        cell: source.cell,
        tool: record.sheet.tool,
        sheetSha256: record.sheet.sha256,
        transforms: [
          ...source.transforms,
          ...(s.placed[i] ?? []),
          ...(s.mirrored ? [{ op: "mirror", axis: "vertical", of: s.family.mirrorOf }] : []),
          ...r.transforms,
          ...styleSteps,
        ],
      });
    });
    const { spec, fields } = familyHandoff(
      record,
      s.family.name,
      strip,
      count,
      s.jitterPx,
      s.family.action && s.family.facing
        ? { action: s.family.action, facing: s.family.facing }
        : undefined,
      s.layout,
      s.family.fields,
    );
    const { frame, anchor } = s.layout;
    const digitalSourceType =
      joined.items[0]?.digitalSourceType ??
      record.digitalSourceType ??
      DIGITAL_SOURCE_TYPES.undeclared;
    const bytes = embedDigitalSourceType(encodePng(strip), "image/png", digitalSourceType);

    const prompt =
      record.generation?.prompt ??
      record.render?.prompt ??
      `Imported from a contact sheet made with ${record.sheet.tool}; that tool's own prompt is not recorded.`;
    const provenance: Provenance = {
      ...(record.origin && { origin: parseOrigin(record.origin) }),
      digitalSourceType,
      // A mirror shares the render's import but was never rendered from the declared model.
      ...(record.sourceDeclaration &&
        !(record.render && s.mirrored) && { sourceDeclaration: record.sourceDeclaration }),
      generator: "sheet-import",
      route:
        unique(calls.map((c) => c.route)).join(" + ") ||
        record.render?.route ||
        `import:${record.sheet.tool}`,
      models: unique([
        ...(record.generation || record.render ? [] : [record.sheet.tool]),
        ...calls.map((c) => c.model),
      ]),
      prompt,
      parameters: {
        ...(record.generation?.parameters ?? {}),
        frame,
        frameCount: count,
        anchor,
        style,
        frames: s.frames,
        ...(s.family.mirrorOf !== undefined && { mirrorOf: s.family.mirrorOf }),
        ...(record.mirrorSource !== undefined && { mirrorSource: record.mirrorSource }),
        ...(record.render && {
          camera: record.render.camera,
          ...(record.render.clip !== undefined && { clip: record.render.clip }),
          groundPoint: record.render.groundPoint,
        }),
        familyReason: s.family.reason,
        commonScale: s.family.frame ? 1 : commonScale,
        jitterPx: s.jitterPx,
        jitterBoundPx: bound,
        importId: record.importId,
      },
      ...(calls.find((c) => c.seed !== undefined)?.seed !== undefined && {
        seed: calls.find((c) => c.seed !== undefined)?.seed as number,
      }),
      requestIds: calls.map((c) => c.requestId),
      referenceHashes: unique(calls.flatMap((c) => c.referenceHashes)),
      bibleVersion: record.bibleVersion,
      ...licenseFields(record.profile, calls),
      providerTerms: unique(
        calls.flatMap((c) => (c.providerTerms !== undefined ? [c.providerTerms] : [])),
      ),
      startedAt: calls[0]?.startedAt ?? record.createdAt,
      finishedAt: calls[calls.length - 1]?.finishedAt ?? record.createdAt,
      costUsd: calls.reduce((sum, c) => sum + (c.costUsd ?? 0), 0),
      calls,
      sheet: record.sheet,
      ...(record.render && { editableSource: record.render.editableSource }),
      ...(record.identity && { identity: record.identity }),
      frames: frameProvenance,
      steps: [
        ...(record.steps ?? []),
        ...familySteps,
        metadataStep(digitalSourceType, [pixelHash(strip)]),
      ],
    };
    const write: TargetWrite = {
      profile: record.profile,
      spec,
      bibleVersion: record.bibleVersion,
      output: {
        bytes,
        mediaType: "image/png",
        extension: "png",
        fields,
      },
      provenance,
      run: { runId: record.importId, candidateId: s.family.name, pickedAt: at },
      targetDir: options.targetDir,
      ...(options.gate && { gate: options.gate }),
      ...(options.registry && { registry: options.registry }),
      ...(options.confirmation && { confirmation: options.confirmation }),
      candidateReview: {
        path: join(options.importDir, "reviews", `${s.family.name}.review.json`),
        root: resolve(options.importDir),
      },
      now,
    };
    pending.push({ s, count, bytes, strip, digitalSourceType, write });
  }
  // Before the first family is written: no two families' writes name or reach one file, and each
  // families-scope preset runs once, over every family of the asset (the library's and these).
  const { prepared: preparedWrites, writer } = await prepareSharedWrites(
    pending.map((p) => p.write),
  );

  // Families sharing atlas pages are written after the family that writes the pages.
  const committed = new Set<number>();
  const order: number[] = [];
  for (const i of writeOrder(writer)) {
    const { s, count, bytes, strip, digitalSourceType, write } = pending[i] as (typeof pending)[0];
    // A failure anywhere in a family's write, its previews after its commit included, names the
    // families whose sprites the written atlas pages hold unwritten.
    try {
      const result = await commitTargetWrite(preparedWrites[i] as PreparedTargetWrite);
      committed.add(i);
      order.push(i);
      const previewFile = `preview/${s.family.name}.png`;
      await writeFile(join(options.importDir, previewFile), bytes);
      const { frame, anchor } = s.layout;
      const durationMs = frameDurationMs(s.layout, record.profile);
      const stripFrames = splitStrip(strip, frame);
      const animation = animationQa(
        {
          frames: stripFrames,
          frame,
          anchor,
          family: s.family.name,
          durationMs,
          ...(record.gait !== undefined && { gait: record.gait }),
          // The edge-halo check measures each frame's fringe against the background its matte removed.
          backgrounds: (write.provenance.frames ?? []).map((f) => matteBackground(f.transforms)),
        },
        record.profile,
        style,
        choices.get(s.family.name),
      );
      const rendered = renderPreviews(stripFrames, {
        anchor,
        loop: choiceLoops(choices.get(s.family.name) ?? UNDECIDED),
        durationMs,
        report: animation,
        digitalSourceType,
      });
      const onionPath = join(options.importDir, "preview", `${s.family.name}.onion.png`);
      const loopPreviewPath = join(options.importDir, "preview", `${s.family.name}.webp`);
      await writeFile(onionPath, rendered.onion);
      await writeFile(loopPreviewPath, rendered.preview);
      previews.push({
        name: s.family.name,
        file: previewFile,
        count,
        jitterPx: s.jitterPx,
        frame,
        durationMs,
      });
      written.push({
        name: s.family.name,
        frames: s.frames,
        transforms: frameChanges(
          s.frames.map((id) => byId.get(id) as ImportedFrame),
          s.registered.map((r, i) => [...(s.placed[i] ?? []), ...r.transforms]),
          style.edges,
        ),
        mirrored: s.mirrored,
        jitterPx: s.jitterPx,
        ...(specFamily?.note !== undefined &&
          specFamily.name === s.family.name && { fieldsNote: specFamily.note }),
        result,
        animation,
        onionPath,
        loopPreviewPath,
      });
    } catch (error) {
      const left = unwrittenInPages(i, writer, committed, preparedWrites);
      if (left === undefined || typeof error !== "object" || error === null) throw error;
      const name = (j: number) => pending[j]?.s.family.name as string;
      const unwrittenInAtlas = {
        writer: name(left.writer),
        families: left.unwritten.map(name),
        files: left.files,
      };
      if (error instanceof Error)
        error.message +=
          `. Families ${unwrittenInAtlas.families.join(", ")} were not written, yet family ` +
          `${unwrittenInAtlas.writer} wrote their sprites into ${left.files.join(", ")}: ` +
          "write them again; each repacks its own sprite in place";
      throw Object.assign(error, { unwrittenInAtlas });
    }
  }

  // Back to the grouping's order, whatever order the families were committed in.
  const byGrouping = <T>(items: T[]) =>
    order
      .map((at, k) => [at, items[k] as T] as const)
      .sort(([a], [b]) => a - b)
      .map(([, item]) => item);
  written.splice(0, written.length, ...byGrouping(written));
  previews.splice(0, previews.length, ...byGrouping(previews));

  const previewPath = join(options.importDir, PREVIEW_FILE);
  await writeFile(
    previewPath,
    previewHtml(previews, record.frame, frameDurationMs(record, record.profile)),
  );
  if (commonScale !== undefined) record.scale ??= commonScale;
  record.written = [
    ...(record.written ?? []),
    {
      at,
      target: resolve(options.targetDir),
      families: written.map((w) => w.name),
      ...(renamedFamily !== undefined && { renamedFamily }),
      files: written.flatMap((w) => w.result.files),
      frames: Object.fromEntries(written.map((w) => [w.name, w.frames])),
      ...(grouping.families.some((f) => f.template !== undefined) && {
        templates: Object.fromEntries(
          grouping.families.flatMap((f) =>
            f.template !== undefined ? [[f.name, f.template] as const] : [],
          ),
        ),
      }),
      ...(staged.some((s) => s.family.frame || s.family.durationMs !== undefined) && {
        layouts: Object.fromEntries(
          staged.flatMap((s) =>
            s.family.frame || s.family.durationMs !== undefined
              ? [
                  [
                    s.family.name,
                    {
                      frame: s.layout.frame,
                      anchor: s.layout.anchor,
                      ...(s.layout.durationMs !== undefined && { durationMs: s.layout.durationMs }),
                    },
                  ] as const,
                ]
              : [],
          ),
        ),
      }),
      ...(staged.some((s) => s.family.fields !== undefined) && {
        fields: Object.fromEntries(
          staged.flatMap((s) =>
            s.family.fields !== undefined ? [[s.family.name, s.family.fields] as const] : [],
          ),
        ),
      }),
      ...(written.some((w) => w.animation.pending?.length) && {
        pending: Object.fromEntries(
          written.flatMap((w) =>
            w.animation.pending?.length
              ? [[w.name, w.animation.pending.map((p) => p.check)] as const]
              : [],
          ),
        ),
      }),
    },
  ];
  await writeImport(options.importDir, record);
  return { families: written, previewPath };
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** A looping preview page: each strip animated with CSS steps at the frame duration. */
export function previewHtml(
  strips: Array<{
    name: string;
    file: string;
    count: number;
    jitterPx: number;
    /** The family's own frame size and frame time, when they differ from the others'. */
    frame?: Size;
    durationMs?: number;
  }>,
  defaultFrame: Size,
  defaultDurationMs: number,
): string {
  const rows = strips.map((s, i) => {
    const frame = s.frame ?? defaultFrame;
    const zoom = Math.max(1, Math.floor(192 / Math.max(frame.width, frame.height)));
    const w = frame.width * zoom;
    const h = frame.height * zoom;
    const total = s.count * (s.durationMs ?? defaultDurationMs);
    return [
      `<figure>`,
      `<div class="sprite" style="width:${w}px;height:${h}px;background-image:url('${escapeHtml(s.file)}');background-size:${w * s.count}px ${h}px;animation:play${i} ${total}ms steps(${s.count}) infinite"></div>`,
      `<figcaption>${escapeHtml(s.name)}: ${s.count} frames, jitter ${s.jitterPx.toFixed(2)} px</figcaption>`,
      `<style>@keyframes play${i}{from{background-position:0 0}to{background-position:-${w * s.count}px 0}}</style>`,
      `</figure>`,
    ].join("");
  });
  return [
    "<!doctype html>",
    '<meta charset="utf-8">',
    "<title>Assetgrove sheet import preview</title>",
    "<style>body{font-family:sans-serif;background:#888;display:flex;flex-wrap:wrap;gap:16px}.sprite{image-rendering:pixelated;background-repeat:no-repeat;background-color:#bbb}</style>",
    ...rows,
    "",
  ].join("\n");
}
