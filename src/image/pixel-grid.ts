/**
 * Recovers the art-pixel grid of generated pixel art. Image models draw "pixel art" at high
 * resolution with uneven pixel sizes, so each art pixel spans a varying block of image pixels.
 *
 * Detection and sampling are `@xprite/pixelate`'s (MIT; docs/decisions/stills.md#pixel-art-is-put-back-on-its-grid-by-xpritepixelate): its Auto detector
 * proposes grids from several published methods (proper-pixel-art's edge mesh, pixel-art-fixer's
 * autocorrelation and run-length vote, among others), puts each cut on a colour edge so cells of
 * uneven width are followed, and says whether the grid it chose is reliable; `RecoverGrid` then
 * gives each cell one colour. Two checks of ours sit on top, so a drawing that is not pixel art is
 * left alone: the cells must be about square, and most of the image's pixels must match the colour
 * their cell was given.
 */
import {
  CellColorPicker,
  detectWithAlgorithm,
  PixelationAlgorithm,
  PixelationMode,
  pixelateImage,
} from "@xprite/pixelate";
import type { PixelGridAnalysis } from "@xprite/pixelate";
import { createRaster, opaqueBox } from "./raster.ts";
import type { Raster } from "./raster.ts";

/** The art-pixel grid found in an image, as provenance records it. */
export interface PixelGrid {
  /** Image pixels per art pixel, per axis (real-valued; uneven cells vary around it). */
  size: { width: number; height: number };
  /** Where the grid starts, in image pixels from the left and top edges. */
  offset: { x: number; y: number };
  /** The art's size in art pixels: the regridded image's width and height. */
  cells: { columns: number; rows: number };
}

export type GridDetection =
  | { grid: PixelGrid; art: Raster }
  | {
      grid?: undefined;
      art?: undefined;
      reason: string;
      /** A grid was found but refused, or the detector failed: the art is not on a grid we trust. */
      rejected: boolean;
    };

/** Width and height of an art pixel may differ by this share. */
const MAX_ASPECT = 0.15;
/** Largest channel difference (alpha included) within which a pixel matches its cell's colour. */
const MATCH_STEP = 32;
/** Share of the image's pixels, away from cell borders, that must match their cell's colour. */
const MIN_MATCH = 0.8;

const round = (n: number) => Math.round(n * 1000) / 1000;

/** The image's cells along one axis: the detector's cuts, else its even grid from the offset. */
function cutsOf(size: number, offset: number, length: number, cuts?: readonly number[]): number[] {
  if (cuts && cuts.length >= 2) return [...cuts];
  const out = [0];
  for (let c = offset > 0 ? offset : size; c < length - size / 2; c += size) out.push(c);
  out.push(length);
  return out;
}

/**
 * The grid's size and offset along one axis, from the detector's cuts: the median step between
 * inner cuts gives the size, the phase most cuts sit on gives the offset, and a least-squares line
 * through the cuts on that phase refines both. The image's own edges are not cuts of the grid, and
 * cuts a detector spaces evenly through a plain margin are outvoted by the art's. Without inner
 * cuts, the detector's own size and offset.
 */
function axisGrid(cuts: readonly number[], size: number, offset: number): [number, number] {
  const inner = cuts.slice(1, -1);
  if (inner.length < 2) return [size, offset];
  const steps = inner
    .slice(1)
    .map((c, i) => c - (inner[i] as number))
    .sort((a, b) => a - b);
  const step = steps[Math.floor(steps.length / 2)] as number;
  const off = (c: number, o: number) => {
    const r = (((c - o) % step) + step) % step;
    return r > step / 2 ? r - step : r;
  };
  let phase = 0;
  let best = Number.POSITIVE_INFINITY;
  for (let o = 0; o < step; o += 0.25) {
    const cost = inner.reduce((sum, c) => sum + Math.abs(off(c, o)), 0);
    if (cost < best) [best, phase] = [cost, o];
  }
  const on = inner.filter((c) => Math.abs(off(c, phase)) <= step / 4);
  const ks = on.map((c) => Math.round((c - phase) / step));
  const n = on.length;
  const mk = ks.reduce((a, b) => a + b, 0) / n;
  const mc = on.reduce((a, b) => a + b, 0) / n;
  const skk = ks.reduce((a, k) => a + (k - mk) ** 2, 0);
  const fitted =
    skk > 0 ? ks.reduce((a, k, i) => a + (k - mk) * ((on[i] as number) - mc), 0) / skk : step;
  const start = (((mc - fitted * mk) % fitted) + fitted) % fitted;
  // A grid starting a fraction of a pixel before the edge starts at it.
  return [fitted, fitted - start < 0.5 ? 0 : start];
}

/**
 * Share of the source's pixels that match their cell's colour in `art`, counting only pixels at
 * least one pixel (or a tenth of the cell) inside their cell, so the soft line a model leaves
 * between two art pixels does not count against the grid. Pixels transparent in both are skipped.
 */
function matchShare(
  src: Raster,
  art: Raster,
  xs: readonly number[],
  ys: readonly number[],
): number {
  let total = 0;
  let matched = 0;
  const inside = (a: number, b: number, length: number): [number, number] => {
    const trim = Math.max(1, (b - a) / 10);
    return [Math.max(0, Math.ceil(a + trim)), Math.min(length, Math.floor(b - trim) + 1)];
  };
  for (let cy = 0; cy < art.height && cy + 1 < ys.length; cy++) {
    const [y0, y1] = inside(ys[cy] as number, ys[cy + 1] as number, src.height);
    for (let cx = 0; cx < art.width && cx + 1 < xs.length; cx++) {
      const [x0, x1] = inside(xs[cx] as number, xs[cx + 1] as number, src.width);
      const o = (cy * art.width + cx) * 4;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const i = (y * src.width + x) * 4;
          if ((src.data[i + 3] ?? 0) === 0 && (art.data[o + 3] ?? 0) === 0) continue;
          total++;
          let d = 0;
          for (let c = 0; c < 4; c++)
            d = Math.max(d, Math.abs((src.data[i + c] ?? 0) - (art.data[o + c] ?? 0)));
          if (d < MATCH_STEP) matched++;
        }
    }
  }
  return total === 0 ? 0 : matched / total;
}

/**
 * Detects the art-pixel grid and, when there is one, samples the art one colour per art pixel.
 * Without one the reason says why: the image is already one image pixel per art pixel, or its art
 * has no consistent grid. Deterministic: the same pixels give the same grid and art.
 */
export function detectPixelGrid(src: Raster): GridDetection {
  const image = { width: src.width, height: src.height, data: new Uint8ClampedArray(src.data) };
  let found: PixelGridAnalysis;
  try {
    found = detectWithAlgorithm(image, PixelationAlgorithm.Auto);
  } catch (error) {
    return { reason: `the grid detector failed: ${(error as Error).message}`, rejected: true };
  }
  if (!found.reliable)
    return {
      reason:
        "no consistent art-pixel grid larger than one image pixel was found (already one image pixel per art pixel, or not pixel art)",
      rejected: false,
    };
  const w = found.cellWidth;
  const h = found.cellHeight;
  if (Math.abs(w - h) > MAX_ASPECT * Math.max(w, h))
    return {
      reason: `the grid found has cells ${round(w)} image pixels wide but ${round(h)} tall, not square art pixels`,
      rejected: true,
    };
  const out = pixelateImage(image, {
    mode: PixelationMode.RecoverGrid,
    grid: found,
    colorPicker: CellColorPicker.TwoStage,
  });
  const art: Raster = { width: out.width, height: out.height, data: new Uint8Array(out.data) };
  const xs = cutsOf(w, found.offsetX, src.width, found.cutsX);
  const ys = cutsOf(h, found.offsetY, src.height, found.cutsY);
  const share = matchShare(src, art, xs, ys);
  if (share < MIN_MATCH)
    return {
      reason: `the grid found (${round(w)}x${round(h)} image pixels per art pixel) leaves only ${Math.round(share * 100)}% of the image's pixels matching their art pixel's colour`,
      rejected: true,
    };
  // The recorded size and offset come from the cuts where the detector gives them: most of its
  // methods return cuts and leave its offset at 0, wherever the grid starts.
  const [width, x] = axisGrid(xs, w, found.offsetX);
  const [height, y] = axisGrid(ys, h, found.offsetY);
  return {
    grid: {
      size: { width: round(width), height: round(height) },
      offset: { x: round(x), y: round(y) },
      cells: { columns: art.width, rows: art.height },
    },
    art,
  };
}

/**
 * The art heights counted as the asked height `asked`: whole heights within one sixth either side
 *, rounded inward so no height more than a sixth off counts (16 gives 14 to 18).
 */
export function artHeightBand(asked: number): [number, number] {
  return [Math.ceil((asked * 5) / 6), Math.floor((asked * 7) / 6)];
}

/**
 * Resamples pixel art already one art pixel per image pixel onto a coarser grid of `size` art
 * pixels: the art is cut into that many even blocks and each block gets one colour of its own
 * pixels (`@xprite/pixelate`'s block picker, with the `two-stage` cell colour `regrid` uses), so no
 * colour is blended and the result is one art pixel per image pixel again.
 */
export function resampleArt(art: Raster, size: { width: number; height: number }): Raster {
  const out = pixelateImage(
    { width: art.width, height: art.height, data: new Uint8ClampedArray(art.data) },
    {
      mode: PixelationMode.Convert,
      targetWidth: size.width,
      targetHeight: size.height,
      blockPicker: true,
      colorPicker: CellColorPicker.TwoStage,
    },
  );
  return { width: out.width, height: out.height, data: new Uint8Array(out.data) };
}

/** The art cropped to its pixels with any opacity. */
function trimmed(art: Raster): Raster {
  const box = opaqueBox(art);
  if (!box || (box.width === art.width && box.height === art.height)) return art;
  const out = createRaster(box.width, box.height);
  for (let y = 0; y < box.height; y++) {
    const from = ((box.y + y) * art.width + box.x) * 4;
    out.data.set(art.data.subarray(from, from + box.width * 4), y * box.width * 4);
  }
  return out;
}

/** What fitting one frame's art to the asked height did ({@link fitArtHeight}). */
export interface FittedArt {
  /** The art's size as it came, in art pixels. */
  from: { width: number; height: number };
  /** A grid still found in the art and recovered again before measuring. */
  regrid?: PixelGrid;
  /** No art-pixel grid was recovered for this frame, so it is never resampled. */
  ungridded?: true;
  /** The art's size once fitted. */
  to: { width: number; height: number };
}

/**
 * Fits pixel art to the asked art height. Each item is one frame's art, cropped to its
 * subject, one art pixel per image pixel as `regrid` left it. Art still on a grid of several image
 * pixels per art pixel is recovered once more. Only art on a recovered grid is resampled: a frame
 * `gridded` marks (its grid recovered before, by `regrid`) or one whose grid is recovered here. When
 * the tallest such frame is taller than the band ({@link artHeightBand}), each of them is resampled
 * by one common factor that brings the tallest to the asked height ({@link resampleArt}). Art with
 * no recovered grid (not pixel art, or a grid never found), and art at or below the band, is left as
 * it is: such art is never shrunk from raw image pixels, pixel art is never enlarged, and the
 * `pixel-fit` check judges the height that results.
 */
export function fitArtHeight(
  arts: readonly Raster[],
  asked: number,
  gridded: readonly boolean[] = [],
): { arts: Raster[]; frames: FittedArt[]; factor: number | null } {
  const recovered = arts.map((art, i) => {
    const again = detectPixelGrid(art);
    return again.grid
      ? { art: trimmed(again.art), regrid: again.grid, onGrid: true }
      : { art, onGrid: gridded[i] === true };
  });
  const tallest = Math.max(0, ...recovered.filter((r) => r.onGrid).map((r) => r.art.height));
  const factor = tallest > (artHeightBand(asked)[1] as number) ? asked / tallest : null;
  const out = recovered.map((r) =>
    factor === null || !r.onGrid
      ? r.art
      : resampleArt(r.art, {
          width: Math.max(1, Math.round(r.art.width * factor)),
          height: Math.max(1, Math.round(r.art.height * factor)),
        }),
  );
  return {
    arts: out,
    frames: recovered.map((r, i) => ({
      from: { width: arts[i]!.width, height: arts[i]!.height },
      ...(r.regrid && { regrid: r.regrid }),
      ...(!r.onGrid && { ungridded: true as const }),
      to: { width: out[i]!.width, height: out[i]!.height },
    })),
    factor: factor === null ? null : round(factor),
  };
}
