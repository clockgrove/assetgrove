import { parseHex, type Raster } from "../image/raster.ts";
import type { SlicedFigure } from "./types.ts";

export const MIN_VISIBLE_ALPHA = 6;

/**
 * An image model's own transparency is not exact: a solid subject comes back at alpha 250 to 254
 * and an empty background at 1 to 4 (measured on OpenAI's image models). Those are solid and clear.
 */
export function settledAlpha(alpha: number): number {
  return alpha >= 250 ? 255 : alpha < MIN_VISIBLE_ALPHA ? 0 : alpha;
}

// A primary key exceeds both other channels. A secondary key has the
// same property in the negative. Leave room for every approved colour.
const order = [1, 4, 2, 0, 3, 5];
const keys = ["#FF0000", "#00FF00", "#0000FF", "#00FFFF", "#FF00FF", "#FFFF00"];
export function pureKey(ground: string) {
  return keys.includes(ground.toUpperCase());
}

function chroma(data: ArrayLike<number>, i: number, key: number) {
  const a = data[i + (key % 3)]!,
    b = data[i + ((key + 1) % 3)]!,
    c = data[i + ((key + 2) % 3)]!;
  return key < 3 ? a - Math.max(b, c) : Math.min(b, c) - a;
}
export function liftKey({ data }: Raster) {
  let index = 1,
    limit = Infinity;
  for (const k of order) {
    let peak = 0;
    for (let i = 0; i < data.length && peak < limit; i += 4)
      if (data[i + 3]) peak = Math.max(peak, chroma(data, i, k));
    if (peak < limit) {
      index = k;
      limit = peak;
    }
    if (!limit) break;
  }
  return { colour: keys[index]!, index, limit, rgb: parseHex(keys[index]!) };
}

function paletteReach(palette: string[], index: number) {
  let peak = 0;
  for (const hex of palette) peak = Math.max(peak, chroma(parseHex(hex), 0, index));
  return peak;
}

export function turnaroundKeys(palette: string[], fullColour = false) {
  const choices = order.map((index) => ({
    index,
    colour: keys[index]!,
    limit: paletteReach(palette, index),
    pixels: 0,
  }));
  if (fullColour) return choices;
  const least = Math.min(...choices.map((c) => c.limit));
  return choices.filter((c) => c.limit === least);
}

export function countPhotoPixels(choices: ReturnType<typeof turnaroundKeys>, { data }: Raster) {
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    for (const choice of choices) if (chroma(data, i, choice.index) > 0) choice.pixels++;
  }
}

// A flat outline can lie exactly on a blend line. Look for the same paint
// across the rim, not just along it (a one-pixel antialiased edge repeats too).
export function solidPatch({ width, height, data }: Raster, p: number) {
  const x = p % width,
    y = Math.floor(p / width);
  for (let top = Math.max(0, y - 2); top <= Math.min(y, height - 3); top++) {
    square: for (let left = Math.max(0, x - 2); left <= Math.min(x, width - 3); left++) {
      for (let row = top; row < top + 3; row++)
        for (let col = left; col < left + 3; col++) {
          const q = row * width + col;
          if (
            data[4 * q] !== data[4 * p] ||
            data[4 * q + 1] !== data[4 * p + 1] ||
            data[4 * q + 2] !== data[4 * p + 2]
          )
            continue square;
        }
      return true;
    }
  }
  return false;
}

export type PaintKey = Pick<ReturnType<typeof liftKey>, "index" | "limit" | "rgb"> & {
  minimum?: number;
};

export function spills(data: Uint8Array, p: number, key: PaintKey) {
  return chroma(data, 4 * p, key.index) - key.limit >= (key.minimum ?? 1);
}

// Gaps deep in a tuft can contain almost pure ground. Use the 98th
// percentile of interior paint, protecting even thin declared colours.
export function interiorKey(
  { crop, mask, background }: SlicedFigure,
  edge: Uint8Array,
  palette: string[],
  ground: string,
  fullColour = false,
): PaintKey | undefined {
  const index = keys.indexOf(ground.toUpperCase());
  if (index < 0) return undefined;
  const counts = new Uint32Array(256);
  let total = 0;
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p] || edge[p]) continue;
    const value = Math.max(0, chroma(crop.data, 4 * p, index));
    counts[value] = counts[value]! + 1;
    total++;
  }
  let rank = Math.ceil(total * 0.98);
  let value = 0;
  while (rank > counts[value]!) {
    rank -= counts[value]!;
    value++;
  }
  let limit = Math.max(value, paletteReach(palette, index));
  const peak = chroma(background, 0, index);
  if (fullColour) {
    // Small solid markings can fall below the percentile or sit entirely in the rim.
    // Keep the last tenth of the span for near-ground paint, as in despill.
    const cutoff = limit + 0.9 * (peak - limit);
    for (let p = 0; p < mask.length; p++) {
      if (!mask[p]) continue;
      const reach = chroma(crop.data, 4 * p, index);
      if (reach > limit && reach < cutoff && solidPatch(crop, p)) limit = reach;
    }
  }
  const span = peak - limit;
  if (span <= 0) return undefined;
  return { index, limit, rgb: background, minimum: span / 10 };
}

// Test the original slice before strand extraction changes colour or alpha.
// A flat opening in the ground itself is outside the slice mask.
export function broadSpill({ crop: { width, data }, mask }: SlicedFigure, key: PaintKey) {
  const heights = new Uint32Array(width);
  let run = 0;
  for (let p = 0; p < mask.length; p++) {
    const x = p % width;
    if (!x) run = 0;
    heights[x] = mask[p] && spills(data, p, key) ? heights[x]! + 1 : 0;
    run = heights[x]! >= 8 ? run + 1 : 0;
    if (run < 8) continue;
    let flat = true;
    for (let c = 0; c < 3 && flat; c++) {
      let low = 255,
        high = 0;
      for (let dy = 0; dy < 8 && flat; dy++) {
        for (let dx = 0; dx < 8; dx++) {
          const value = data[4 * (p - dy * width - dx) + c]!;
          low = Math.min(low, value);
          high = Math.max(high, value);
          if (high - low > 24) {
            flat = false;
            break;
          }
        }
      }
    }
    if (flat) return true;
  }
  return false;
}

// Opposite channel casts of 25 can shift solid paint by 50. A cast
// continues into the surrounding coat. Edge blends and small dots do not.
function continuousCast(
  { width, height, data }: Raster,
  p: number,
  index: number,
  minimum: number,
) {
  const x = p % width,
    y = Math.floor(p / width);
  if (x < 3 || y < 3 || x >= width - 3 || y >= height - 3) return false;
  let support = 0;
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      const i = 4 * (p + dy * width + dx);
      if (settledAlpha(data[i + 3]!) !== 255) return false;
      if ((Math.abs(dx) === 3 || Math.abs(dy) === 3) && chroma(data, i, index) >= minimum)
        support++;
    }
  }
  return support >= 12;
}

// Matte extraction can leave key islands inside solid paint. Native alpha
// can also arrive with key already mixed into the edge RGB.
export function despill(paint: Raster, key: PaintKey, rim?: Uint8Array) {
  const { index, limit, rgb } = key;
  const span = chroma(rgb, 0, index) - limit;
  const { data } = paint;
  // Classify against the unchanged neighbourhood before unmixing any pixels.
  const cast = new Uint8Array(data.length / 4);
  for (let i = 0; i < data.length; i += 4) {
    if (settledAlpha(data[i + 3]!) !== 255) continue;
    const value = chroma(data, i, index);
    const excess = value - limit;
    if (
      excess > 0 &&
      excess <= 50 &&
      excess < 0.9 * span &&
      continuousCast(paint, i / 4, index, Math.max(limit + 1, value - 5))
    )
      cast[i / 4] = 1;
  }
  for (let i = 0; i < data.length; i += 4) {
    const alpha = settledAlpha(data[i + 3]!);
    data[i + 3] = alpha;
    if (!alpha) continue;
    const excess = chroma(data, i, index) - limit;
    const solid = alpha === 255 && excess < (key.minimum ?? 1);
    if (excess <= 0 || (solid ? !rim?.[i / 4] : cast[i / 4])) continue;
    const spill = excess / span;
    if (spill >= 0.9) {
      data[i + 3] = 0;
      continue;
    }
    for (let c = 0; c < 3; c++) {
      const ground = rgb[c]!;
      data[i + c] = Math.max(
        0,
        Math.min(255, Math.round((data[i + c]! - spill * ground) / (1 - spill))),
      );
    }
    if (!solid) data[i + 3] = Math.min(alpha, Math.round(255 * (1 - spill)));
  }
}
