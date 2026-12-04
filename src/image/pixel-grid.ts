/**
 * Recovers the art-pixel grid of generated pixel art (#823). Image models draw "pixel art" at high
 * resolution with uneven pixel sizes, so each art pixel spans a varying block of image pixels.
 *
 * Detection and sampling are `@xprite/pixelate`'s (MIT; docs/decisions.md): its Auto detector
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
  | { grid?: undefined; art?: undefined; reason: string };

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
    return { reason: `the grid detector failed: ${(error as Error).message}` };
  }
  if (!found.reliable)
    return {
      reason:
        "no consistent art-pixel grid larger than one image pixel was found (already one image pixel per art pixel, or not pixel art)",
    };
  const w = found.cellWidth;
  const h = found.cellHeight;
  if (Math.abs(w - h) > MAX_ASPECT * Math.max(w, h))
    return {
      reason: `the grid found has cells ${round(w)} image pixels wide but ${round(h)} tall, not square art pixels`,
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
    };
  return {
    grid: {
      size: { width: round(w), height: round(h) },
      offset: { x: round(found.offsetX), y: round(found.offsetY) },
      cells: { columns: art.width, rows: art.height },
    },
    art,
  };
}
