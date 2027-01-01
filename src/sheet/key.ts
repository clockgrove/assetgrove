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
const keys = ["#FF0000", "#00FF00", "#0000FF", "#00FFFF", "#FF00FF", "#FFFF00"];
function chroma(data: ArrayLike<number>, i: number, key: number) {
  const a = data[i + (key % 3)]!,
    b = data[i + ((key + 1) % 3)]!,
    c = data[i + ((key + 2) % 3)]!;
  return key < 3 ? a - Math.max(b, c) : Math.min(b, c) - a;
}
export function liftKey({ data }: Raster) {
  let index = 1,
    limit = Infinity;
  for (const k of [1, 4, 2, 0, 3, 5]) {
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

export type PaintKey = Pick<ReturnType<typeof liftKey>, "index" | "limit" | "rgb">;

export function spills(data: Uint8Array, p: number, key: PaintKey) {
  return chroma(data, 4 * p, key.index) > key.limit;
}

// Include solid outlines and thin parts in the limit. Exclude blends even
// deep inside a tuft, where they would set the limit to the spill itself.
export function interiorKey(
  { crop, mask, background }: SlicedFigure,
  blends: Int32Array,
): PaintKey | undefined {
  let index = 0;
  for (let k = 1; k < keys.length; k++)
    if (chroma(background, 0, k) > chroma(background, 0, index)) index = k;
  const peak = chroma(background, 0, index);
  // Muted grounds have too little channel separation for a reliable
  // chroma key. Use the strand's solid root for unmixing alone.
  if (peak <= 50) return undefined;
  let limit = -Infinity;
  for (let p = 0; p < mask.length; p++)
    if (mask[p] && blends[p] === -1) limit = Math.max(limit, chroma(crop.data, 4 * p, index));
  if (!Number.isFinite(limit) || peak <= limit) return undefined;
  return { index, limit: Math.max(0, limit), rgb: background };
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
export function despill(paint: Raster, { index, limit, rgb }: PaintKey) {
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
    if (excess <= 0 || cast[i / 4]) continue;
    const spill = excess / span;
    if (spill >= 0.9) {
      data[i + 3] = 0;
      continue;
    }
    for (let c = 0; c < 3; c++) {
      const key = rgb[c]!;
      data[i + c] = Math.max(
        0,
        Math.min(255, Math.round((data[i + c]! - spill * key) / (1 - spill))),
      );
    }
    data[i + 3] = Math.min(alpha, Math.round(255 * (1 - spill)));
  }
}
