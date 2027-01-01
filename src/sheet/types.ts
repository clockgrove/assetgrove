/**
 * Shared types of the sheet import path: slice → matte → register → group → write.
 * Coordinates are integer pixels; boxes are `{ x, y, width, height }` with x, y the top-left.
 */
import type { Facing } from "../animation/facing.ts";
import type { Raster } from "../image/raster.ts";
import type { Box, Point, Rgb, Size, Transform } from "../types.ts";

/** One figure found on the sheet, before background removal. */
export interface SlicedFigure {
  /** 1-based number in reading order (rows top to bottom, then left to right). */
  id: number;
  /** The grid cell it sits in; without a grid, its row and column in reading order. */
  cell: { row: number; column: number; box: Box };
  /**
   * The crop's box in sheet coordinates: the figure's extent plus padding, clipped to its cell when
   * the grid was given (a detected grid's cells only order the figures, so nothing is clipped).
   */
  box: Box;
  /** The sheet's pixels inside `box`, unchanged (RGBA; alpha is whatever the sheet had). */
  crop: Raster;
  /**
   * Per crop pixel (row-major, crop.width * crop.height): 1 where the pixel belongs to the figure
   * (its foreground components), 0 elsewhere. Labels, specks, neighbouring figures and background,
   * enclosed background included, are 0, so they never reach a frame.
   */
  mask: Uint8Array;
  /**
   * Per crop pixel: 1 on other foreground in the crop (labels, specks, neighbours) and its fringe.
   * Matting gives these pixels alpha 0 even beside the figure. Optional for hand-built figures.
   */
  excluded?: Uint8Array;
  /** The background colour estimated for this figure's cell (or neighbourhood). */
  background: Rgb;
  /** Whether slicing separated the figure by colour instead of sheet transparency. */
  usesBackgroundColour?: boolean;
  /** Whole-picture decision for generated artwork. Imports retain their local matte rules. */
  sourceAlpha?: boolean;
  /** What slicing did to reach this figure, for provenance: crop, label and speck removal. */
  transforms: Transform[];
}

export interface SliceResult {
  mode: "grid" | "components";
  /** The grid, when one was given or detected. */
  grid?: { columns: number; rows: number; cell: Size; origin: Point };
  /** The sheet-wide background estimate (median of the border pixels). */
  background: Rgb;
  figures: SlicedFigure[];
}

export interface SliceOptions {
  /**
   * An explicit grid: columns (and optionally rows, cell size and origin). When absent the grid is
   * detected; when none is detected the figures are located as connected components.
   */
  grid?: {
    columns: number;
    rows?: number;
    cellWidth?: number;
    cellHeight?: number;
    origin?: Point;
  };
  /**
   * The number of figures the sheet must hold (a spec's `frames.count`). Slicing refuses a sheet
   * that holds another number with a SliceError naming the cells or figures behind the difference.
   */
  count?: number;
  /** Skip grid detection and locate figures as connected components. Default false. */
  components?: boolean;
  /** RGB distance from the background beyond which a pixel is foreground. Default 40. */
  tolerance?: number;
  /** A component smaller than this fraction of the largest figure is a label or speck. Default 0.04. */
  labelFraction?: number;
  /**
   * Only with a given grid: each cell's figure is judged on that cell alone. Its largest part
   * counts when it is at least the speck bound, 0.5% of the cell's area, and the other cells' figures
   * play no part.
   */
  cellAlone?: boolean;
  /** Padding in px kept around each figure's extent in the crop. Default 4. */
  padding?: number;
  /**
   * What each ambiguous blob is, as a `sheet-blob` decision answered (src/sheet/blobs.ts), by the
   * blob's id from `ambiguousBlobs`. A blob with no verdict keeps the area rule.
   */
  blobs?: BlobVerdict[];
}

/**
 * What a blob on a sheet is: a whole figure, part of the figure next to it (a detached tail
 * segment, a dust puff, a thrown prop), a label, or a speck.
 */
export type BlobKind = "figure" | "part" | "label" | "speck";

export const BLOB_KINDS: readonly BlobKind[] = ["figure", "part", "label", "speck"];

/** The answer for one blob, by its id (`x,y,WxH`: its box on the sheet). */
export interface BlobVerdict {
  id: string;
  kind: BlobKind;
  /** For a `part`: the id of the figure it joins, else the nearest figure. */
  with?: string;
}

/** A figure with its background removed: straight (not premultiplied) RGBA at sheet resolution. */
export interface MattedFigure {
  image: Raster;
  /** Edge-quality measurements for the halo and leftover-background check. */
  quality: MatteQuality;
  transforms: Transform[];
}

export interface MatteQuality {
  /** Pixels with 0 < alpha < 255. */
  softPixels: number;
  /** Visible pixels (alpha > 0) next to a transparent one whose colour is within tolerance of the background. */
  haloPixels: number;
  /** All visible edge pixels (alpha > 0 next to a transparent one). */
  edgePixels: number;
  /** haloPixels / edgePixels (0 when there is no edge). */
  haloFraction: number;
  /** Visible pixels (alpha > 0). */
  visiblePixels: number;
  /**
   * Opaque interior pixels (alpha 255, not on the edge) that are the background colour itself:
   * leftover background inside the figure. 0 for source-alpha sheets, whose background is alpha.
   */
  backgroundPixels: number;
}

/** Where a frame sits after registration, measured on the registered frame. */
export interface FrameMeasure {
  /** The lowest row with alpha >= the measuring threshold (the feet baseline), in frame px. */
  baseline: number;
  /** Centre x of the ground footprint (pixels at or above the threshold in the bottom 10% of the figure's height), in frame px. */
  footX: number;
  /** Alpha-weighted centre of mass, in frame px. */
  centerX: number;
  centerY: number;
  /** Sum of alpha / 255 (the opaque area in px). */
  area: number;
}

/**
 * The point registration puts on anchor.x: `center`, the alpha-weighted centre of mass, or
 * `footprint`, the centre of the ground footprint (the bottom 10% of the figure's height).
 */
export type RegisterPin = "center" | "footprint";

export interface RegisterOptions {
  /** The target's frame size. */
  frame: Size;
  /** The pivot: the feet baseline goes to anchor.y and each figure's pin point to anchor.x. */
  anchor: Point;
  /** `crisp` resamples nearest-neighbour; `antialiased` filters (premultiplied). */
  edges: "antialiased" | "crisp";
  /** Alpha at or above which a pixel counts for the baseline. Default 128. */
  measureThreshold?: number;
  /** Pixels kept free inside the frame edge when fitting the common scale. Default 1. */
  margin?: number;
  /**
   * For each figure, the family it belongs to (any key). Within a family each figure's scale is
   * normalised to the family's median sqrt(area), the correction clamped to `clamp`. Omit to
   * register without normalisation.
   */
  families?: string[];
  /**
   * One pin per figure: the point put on anchor.x. Default: every figure's centre of mass. A planted
   * family pins its footprint; a family whose contacts move pins its centre of mass.
   */
  pins?: RegisterPin[];
  /** Bounds of the per-figure normalisation factor. Default [0.8, 1.25]. */
  clamp?: [number, number];
  /** Use this common scale instead of fitting one. */
  scale?: number;
  /**
   * Place each figure as drawn at scale 1 (its cell centred across the frame) instead of pinning
   * each to the anchor: the cells move as one so the lowest baseline across them sits on anchor.y.
   * Jitter is then measured against the figures' own median placement.
   */
  asDrawn?: boolean;
}

export interface RegisteredFrame {
  /** RGBA, exactly frame.width x frame.height. */
  image: Raster;
  /** Measured on `image`. */
  measure: FrameMeasure;
  /** Largest of |baseline - anchor.y| and |pin x - (anchor.x + 0.5)| (a pixel's centre is x + 0.5), in px. */
  jitterPx: number;
  /** The scale and normalisation applied, and the placement, for provenance. */
  transforms: Transform[];
}

export interface Registration {
  frames: RegisteredFrame[];
  /** The common scale (source px → frame px) before per-figure normalisation. */
  scale: number;
  /** The largest jitterPx over the frames. */
  jitterPx: number;
}

/** One proposed or confirmed animation family. */
export interface FamilyGroup {
  /** For example "idle" or "walk-right"; becomes the spec's animationFamily. */
  name: string;
  /** Frame numbers in play order. Ignored (may be omitted) when `mirrorOf` is set. */
  frames?: number[];
  /** This family is the horizontal mirror of the named family's frames, in the same order. */
  mirrorOf?: string;
  /** Why the frames belong together, in this order. */
  reason: string;
  /**
   * The motion template the author declares for this family (`none`: no template applies). Unset:
   * the template named like the family, else `animation-qa` decides it (docs/animation.md).
   */
  template?: string;
  /** The action this family shows (for example "walk"); set together with `facing`. The engine animation is `<action>_<facing>`. */
  action?: string;
  /** The side the subject faces throughout the family; set together with `action`. */
  facing?: Facing;
  /** This family's frame size; its frames are placed at scale 1, unscaled. Unset: the import's. */
  frame?: Size;
  /**
   * With `frame`: the family's frames are already registered on this point of that frame, as on
   * their sheet (a render's ground point). Each frame is kept exactly where its sheet cell drew it,
   * at scale 1, and the anchor is recorded as the family's. Unset: the bottom centre of `frame`.
   */
  anchor?: Point;
  /** This family's frame time in ms, over the import's. */
  durationMs?: number;
  /** Target fields this family hands off with, over the import's and the requesting spec's. */
  fields?: Record<string, unknown>;
}

/**
 * The grouping file. The vision model's proposal is written with `status: "proposed"`; only the
 * author sets `"confirmed"`, after editing families, order, mirrors and frames. Nothing written
 * into a target comes from a grouping that is not confirmed.
 */
export interface Grouping {
  status: "proposed" | "confirmed";
  families: FamilyGroup[];
  /** Frames the proposal left out of every family. */
  unassigned: number[];
  notes?: string;
  /** The model call that proposed it, when one did. */
  proposedBy?: { model: string; requestId: string };
}
