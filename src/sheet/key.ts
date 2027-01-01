import { chroma, coatDistances, coatEdge, colourId } from "./coat.ts";
import { parseHex, type Raster } from "../image/raster.ts";
import type { SlicedFigure } from "./types.ts";

/**
 * An image model's own transparency is not exact: a solid subject comes back at alpha 250 to 254
 * and an empty background at 1 to 4 (measured on OpenAI's image models). Those are solid and clear.
 */
export function settledAlpha(alpha: number): number {
  return alpha >= 250 ? 255 : alpha <= 5 ? 0 : alpha;
}

// A primary key exceeds both other channels. A secondary key has the
// same property in the negative. Leave room for every approved colour.
const order = [1, 4, 2, 0, 3, 5];
const keys = ["#FF0000", "#00FF00", "#0000FF", "#00FFFF", "#FF00FF", "#FFFF00"];
export function pureKey(ground: string) {
  return keys.includes(ground.toUpperCase());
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
  const own = new Set<number>();
  for (let i = 0; i < data.length; i += 4)
    if (settledAlpha(data[i + 3]!) === 255) own.add(colourId(data, i));
  return { own, colour: keys[index]!, index, limit, rgb: parseHex(keys[index]!) };
}

function paletteReach(palette: string[], index: number) {
  let peak = 0;
  for (const hex of palette) peak = Math.max(peak, chroma(parseHex(hex), 0, index));
  return peak;
}

export function turnaroundKeys(palette: string[]) {
  const choices = order.map((index) => ({
    index,
    colour: keys[index]!,
    limit: paletteReach(palette, index),
    pixels: 0,
  }));
  const least = Math.min(...choices.map((c) => c.limit));
  return choices.filter((c) => c.limit === least);
}

export function countPhotoPixels(choices: ReturnType<typeof turnaroundKeys>, { data }: Raster) {
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    for (const choice of choices) if (chroma(data, i, choice.index) > 0) choice.pixels++;
  }
}

export type PaintKey = Pick<ReturnType<typeof liftKey>, "own" | "index" | "limit" | "rgb"> & {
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
  const limit = Math.max(value, paletteReach(palette, index));
  const span = chroma(background, 0, index) - limit;
  if (span <= 0) return undefined;
  return {
    own: new Set(palette.map((hex) => colourId(parseHex(hex), 0))),
    index,
    limit,
    rgb: background,
    minimum: span / 10,
  };
}

// Test the original slice before strand extraction changes colour or alpha.
// A flat opening in the ground itself is outside the slice mask.
export function broadSpill(
  { crop: { width, data }, mask }: SlicedFigure,
  key: PaintKey,
  size: number,
) {
  const heights = new Uint32Array(width);
  let run = 0;
  for (let p = 0; p < mask.length; p++) {
    const x = p % width;
    if (!x) run = 0;
    heights[x] = mask[p] && spills(data, p, key) ? heights[x]! + 1 : 0;
    run = heights[x]! >= size ? run + 1 : 0;
    if (run < size) continue;
    let flat = true;
    for (let c = 0; c < 3 && flat; c++) {
      let low = 255,
        high = 0;
      for (let dy = 0; dy < size && flat; dy++) {
        for (let dx = 0; dx < size; dx++) {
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
  radius: number,
) {
  const x = p % width,
    y = Math.floor(p / width);
  if (x < radius || y < radius || x >= width - radius || y >= height - radius) return false;
  let support = 0;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const i = 4 * (p + dy * width + dx);
      if (settledAlpha(data[i + 3]!) !== 255) return false;
      if ((Math.abs(dx) === radius || Math.abs(dy) === radius) && chroma(data, i, index) >= minimum)
        support++;
    }
  }
  return support >= 4 * radius;
}

// Matte extraction can leave key islands inside solid paint. Native alpha
// can also arrive with key already mixed into the edge RGB.
export function despill(paint: Raster, key: PaintKey, distances = coatDistances(paint)) {
  const { index, limit, rgb } = key;
  const span = chroma(rgb, 0, index) - limit;
  const { data } = paint;
  for (let i = 3; i < data.length; i += 4) data[i] = settledAlpha(data[i]!);
  const edge = coatEdge(paint, key, distances);
  // Classify against the unchanged neighbourhood before unmixing any pixels.
  const cast = new Uint8Array(data.length / 4);
  for (let i = 0; i < data.length; i += 4) {
    if (edge[i / 4] || data[i + 3] !== 255) continue;
    const value = chroma(data, i, index);
    const excess = value - limit;
    if (
      excess > 0 &&
      excess <= 50 &&
      excess < 0.9 * span &&
      continuousCast(paint, i / 4, index, Math.max(limit + 1, value - 5), distances.cast)
    )
      cast[i / 4] = 1;
  }
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3]!;
    if (!alpha || edge[i / 4]) continue;
    const excess = chroma(data, i, index) - limit;
    const solid = alpha === 255 && excess < (key.minimum ?? 1);
    if (excess <= 0 || solid || cast[i / 4]) continue;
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
    data[i + 3] = Math.min(alpha, Math.round(255 * (1 - spill)));
  }
}
