/**
 * Recovers the art-pixel grid of generated pixel art (#823). Image models draw "pixel art" at high
 * resolution with uneven pixel sizes, so each art pixel spans a varying block of image pixels.
 *
 * The method is the edge-mesh fit of proper-pixel-art and pixel-art-fixer's period search: per
 * axis, the colour edges between neighbouring columns (rows) are counted into a profile, its peaks
 * are the art-pixel boundaries, and a uniform comb `offset + k × size` (size real-valued, 2 image
 * pixels or more) is fitted to them. A comb scores by how many peaks it explains and how many of
 * its own lines fall on a peak, so neither a half-size comb (half its lines empty) nor a
 * double-size one (half the peaks unexplained) wins. The winner is refined by least squares on the
 * peaks it explains. The image is then sampled one colour per cell, the per-channel median of the
 * cell's inner area, and the fit is accepted only when most of the art's pixels match their
 * cell's colour. docs/decisions.md records why no library is used.
 */
import { createRaster } from "./raster.ts";
import type { Raster } from "./raster.ts";

/** A uniform art-pixel grid: cell `k` on an axis spans `[offset + k × size, offset + (k + 1) × size)`. */
export interface PixelGrid {
  /** Image pixels per art pixel, per axis (real-valued). */
  size: { width: number; height: number };
  /** Where the first whole cell boundary lies, per axis, in `[0, size)`. */
  offset: { x: number; y: number };
  /** The art's size in art pixels: the regridded image's width and height. */
  cells: { columns: number; rows: number };
}

export type GridDetection = { grid: PixelGrid } | { grid?: undefined; reason: string };

/** A colour step at least this large (largest channel difference, alpha included) is an edge. */
const EDGE_STEP = 32;
/** Smallest art pixel looked for, in image pixels. */
const MIN_SIZE = 2;
/** Largest art pixel looked for, in image pixels. */
const MAX_SIZE = 128;
/** At least this many art pixels per axis. */
const MIN_CELLS = 8;
/** A boundary may sit this far from the comb's line, as a share of the size (uneven sizes). */
const TOLERANCE = 0.2;
/** The smallest comb score (the harmonic mean of explained peaks and supported lines) accepted. */
const MIN_SCORE = 0.5;
/** Width and height of an art pixel may differ by this share. */
const MAX_ASPECT = 0.1;
/** Share of the art's pixels that must match their cell's colour within EDGE_STEP. */
const MIN_MATCH = 0.85;
/** Share of the colour edges across an axis that must lie on the grid's lines. */
const MIN_ON_LINES = 0.75;

const round = (n: number) => Math.round(n * 1000) / 1000;

function step(data: Uint8Array, i: number, j: number): number {
  let d = 0;
  for (let c = 0; c < 4; c++) d = Math.max(d, Math.abs((data[i + c] ?? 0) - (data[j + c] ?? 0)));
  return d;
}

/**
 * Per axis, entry `p` (1 ≤ p < length) counts the lines across the image whose colour steps at
 * least EDGE_STEP between pixel `p - 1` and pixel `p`.
 */
function edgeProfiles(src: Raster): { x: number[]; y: number[] } {
  const { width, height, data } = src;
  const x = new Array<number>(width).fill(0);
  const y = new Array<number>(height).fill(0);
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const i = (row * width + col) * 4;
      if (col > 0 && step(data, i, i - 4) >= EDGE_STEP) x[col] = (x[col] ?? 0) + 1;
      if (row > 0 && step(data, i, i - width * 4) >= EDGE_STEP) y[row] = (y[row] ?? 0) + 1;
    }
  }
  return { x, y };
}

/**
 * Boundary positions: local maxima of the profile (a plateau counts once, at its centre) holding
 * at least a fifth of the strongest boundary's count, so noise inside a cell does not count.
 */
function peaks(profile: readonly number[]): number[] {
  const max = Math.max(0, ...profile);
  if (max === 0) return [];
  const floor = Math.max(2, max / 5);
  const out: number[] = [];
  let p = 1;
  while (p < profile.length) {
    const v = profile[p] ?? 0;
    let end = p;
    while (end + 1 < profile.length && profile[end + 1] === v) end++;
    const before = profile[p - 1] ?? 0;
    const after = profile[end + 1] ?? 0;
    if (v >= floor && v > before && v >= after) out.push((p + end) / 2);
    p = end + 1;
  }
  return out;
}

interface AxisFit {
  size: number;
  offset: number;
  score: number;
}

const circular = (a: number, b: number, size: number) => {
  const d = Math.abs(a - b) % size;
  return Math.min(d, size - d);
};

/** How well the comb `offset + k × size` fits the peaks: the harmonic mean of recall and precision. */
function combScore(found: readonly number[], size: number, offset: number): number {
  const tol = Math.max(1, TOLERANCE * size);
  const first = found[0] as number;
  const last = found[found.length - 1] as number;
  let explained = 0;
  for (const p of found) if (circular(p, offset, size) <= tol) explained++;
  let lines = 0;
  let supported = 0;
  let i = 0;
  for (let k = Math.ceil((first - tol - offset) / size); offset + k * size <= last + tol; k++) {
    const line = offset + k * size;
    lines++;
    while (i < found.length && (found[i] as number) < line - tol) i++;
    if (i < found.length && Math.abs((found[i] as number) - line) <= tol) supported++;
  }
  const recall = explained / found.length;
  const precision = lines === 0 ? 0 : supported / lines;
  return recall + precision === 0 ? 0 : (2 * recall * precision) / (recall + precision);
}

/** Least-squares `offset + k × size` through the peaks within tolerance of the comb. */
function refine(found: readonly number[], fit: AxisFit): AxisFit {
  const tol = Math.max(1, TOLERANCE * fit.size);
  const pts: Array<[number, number]> = [];
  for (const p of found) {
    const k = Math.round((p - fit.offset) / fit.size);
    if (Math.abs(p - (fit.offset + k * fit.size)) <= tol) pts.push([k, p]);
  }
  if (pts.length < 2) return fit;
  const n = pts.length;
  const mk = pts.reduce((s, [k]) => s + k, 0) / n;
  const mp = pts.reduce((s, [, p]) => s + p, 0) / n;
  let num = 0;
  let den = 0;
  for (const [k, p] of pts) {
    num += (k - mk) * (p - mp);
    den += (k - mk) ** 2;
  }
  if (den === 0) return fit;
  const size = num / den;
  if (!(size >= MIN_SIZE)) return fit;
  const offset = (((mp - size * mk) % size) + size) % size;
  return { size, offset, score: fit.score };
}

/** The best comb for one axis's peaks, or undefined when none is good enough. */
function fitAxis(found: readonly number[], length: number): AxisFit | undefined {
  const maxSize = Math.min(MAX_SIZE, length / MIN_CELLS);
  if (found.length < 3 || maxSize < MIN_SIZE) return undefined;
  let best: AxisFit | undefined;
  // Steps fine enough that the comb drifts under half a pixel across the image (least squares
  // refines the winner).
  const growth = 1 + Math.max(0.5 / length, 0.002);
  for (let size = MIN_SIZE; size <= maxSize; size *= growth) {
    const tol = Math.max(1, TOLERANCE * size);
    // The offset that explains the most peaks is within tolerance of one of the peaks' phases.
    const phases = [...new Set(found.map((p) => round(p % size)))];
    let bestOffset = 0;
    let bestCount = -1;
    for (const phase of phases) {
      let count = 0;
      for (const p of found) if (circular(p, phase, size) <= tol) count++;
      if (count > bestCount) {
        bestCount = count;
        bestOffset = phase;
      }
    }
    const score = combScore(found, size, bestOffset);
    // A larger size wins a tie: a comb of half the size explains the same peaks too.
    if (!best || score >= best.score - 1e-9) best = { size, offset: bestOffset, score };
  }
  if (!best || best.score < MIN_SCORE) return undefined;
  return refine(found, best);
}

/**
 * Share of the profile's edges lying on the comb's lines: within a fifth of the size, and strictly
 * under half a pixel for the smallest sizes, so art drawn one image pixel per art pixel, whose edges
 * fall anywhere, does not pass for a small grid.
 */
function onLines(profile: readonly number[], fit: { size: number; offset: number }): number {
  const tol = Math.max(0.5, TOLERANCE * fit.size);
  let all = 0;
  let on = 0;
  profile.forEach((count, p) => {
    all += count;
    if (circular(p, fit.offset, fit.size) < tol) on += count;
  });
  return all === 0 ? 0 : on / all;
}

/** The cells along one axis: those at least half inside the image, as [start, end) spans. */
function spans(fit: { size: number; offset: number }, length: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let k = -1; fit.offset + k * fit.size < length; k++) {
    const start = fit.offset + k * fit.size;
    const end = start + fit.size;
    const inside = Math.min(end, length) - Math.max(start, 0);
    if (inside >= fit.size / 2) out.push([start, end]);
  }
  return out;
}

/** The inner part of a span (a fifth trimmed each side), as whole pixel indices clamped to the image. */
function inner([start, end]: [number, number], length: number): [number, number] {
  const trim = (end - start) / 5;
  const a = Math.min(length - 1, Math.max(0, Math.floor(start + trim)));
  const b = Math.min(length, Math.max(a + 1, Math.ceil(end - trim)));
  return [a, b];
}

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  return values[Math.floor((values.length - 1) / 2)] as number;
}

/** One colour per cell of the grid: the per-channel median of the cell's inner pixels. */
export function regrid(src: Raster, grid: PixelGrid): Raster {
  const cols = spans({ size: grid.size.width, offset: grid.offset.x }, src.width);
  const rows = spans({ size: grid.size.height, offset: grid.offset.y }, src.height);
  const out = createRaster(cols.length, rows.length);
  rows.forEach((rowSpan, cy) => {
    const [y0, y1] = inner(rowSpan, src.height);
    cols.forEach((colSpan, cx) => {
      const [x0, x1] = inner(colSpan, src.width);
      const channels: number[][] = [[], [], [], []];
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++)
          for (let c = 0; c < 4; c++) channels[c]?.push(src.data[(y * src.width + x) * 4 + c] ?? 0);
      const o = (cy * out.width + cx) * 4;
      for (let c = 0; c < 4; c++) out.data[o + c] = median(channels[c] as number[]);
    });
  });
  return out;
}

/**
 * Share of the art's pixels matching their cell's colour within EDGE_STEP. A pixel counts when it
 * or its cell is not fully transparent and it lies a pixel (or a tenth of the size) inside its
 * cell, so the soft line a model leaves between two art pixels does not count against the fit.
 */
function matchShare(src: Raster, grid: PixelGrid, art: Raster): number {
  const cols = spans({ size: grid.size.width, offset: grid.offset.x }, src.width);
  const rows = spans({ size: grid.size.height, offset: grid.offset.y }, src.height);
  const within = ([start, end]: [number, number], length: number): [number, number] => {
    const trim = Math.max(1, (end - start) / 10);
    return [Math.max(0, Math.ceil(start + trim)), Math.min(length, Math.floor(end - trim) + 1)];
  };
  let total = 0;
  let matched = 0;
  rows.forEach((rowSpan, cy) => {
    const [y0, y1] = within(rowSpan, src.height);
    cols.forEach((colSpan, cx) => {
      const [x0, x1] = within(colSpan, src.width);
      const o = (cy * art.width + cx) * 4;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const i = (y * src.width + x) * 4;
          if ((src.data[i + 3] ?? 0) === 0 && (art.data[o + 3] ?? 0) === 0) continue;
          total++;
          let d = 0;
          for (let c = 0; c < 4; c++)
            d = Math.max(d, Math.abs((src.data[i + c] ?? 0) - (art.data[o + c] ?? 0)));
          if (d < EDGE_STEP) matched++;
        }
    });
  });
  return total === 0 ? 0 : matched / total;
}

/**
 * Detects the art-pixel grid: a uniform grid of 2 to 128 image pixels per art pixel, with at least
 * 8 art pixels per axis, whose cells hold one colour each. Without one the reason says why: the
 * image is already one image pixel per art pixel, or its art has no consistent grid.
 */
export function detectPixelGrid(src: Raster): GridDetection {
  const profiles = edgeProfiles(src);
  const fx = fitAxis(peaks(profiles.x), src.width);
  const fy = fitAxis(peaks(profiles.y), src.height);
  if (!fx || !fy)
    return {
      reason: `no art-pixel grid of ${MIN_SIZE} or more image pixels found across the ${!fx ? "columns" : "rows"}`,
    };
  if (Math.abs(fx.size - fy.size) > MAX_ASPECT * Math.max(fx.size, fy.size))
    return {
      reason: `the art pixels found are ${round(fx.size)} image pixels wide but ${round(fy.size)} tall`,
    };
  for (const [axis, profile, fit] of [
    ["columns", profiles.x, fx],
    ["rows", profiles.y, fy],
  ] as const) {
    const share = onLines(profile, fit);
    if (share < MIN_ON_LINES)
      return {
        reason: `only ${Math.round(share * 100)}% of the colour edges across the ${axis} lie on the lines of the best grid found (${round(fit.size)} image pixels per art pixel)`,
      };
  }
  const draft: PixelGrid = {
    size: { width: round(fx.size), height: round(fy.size) },
    offset: { x: round(fx.offset), y: round(fy.offset) },
    cells: { columns: 0, rows: 0 },
  };
  const art = regrid(src, draft);
  const grid: PixelGrid = { ...draft, cells: { columns: art.width, rows: art.height } };
  const share = matchShare(src, grid, art);
  if (share < MIN_MATCH)
    return {
      reason: `a grid of ${grid.size.width}x${grid.size.height} image pixels per art pixel was found, but only ${Math.round(share * 100)}% of the art's pixels match their cell's colour`,
    };
  return { grid };
}
