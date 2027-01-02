import type { Raster } from "./image/raster.ts";
import type { Rgb } from "./types.ts";

const SHADOW = 0.25;

function brightness([r, g, b]: Rgb) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function segments(inks: Rgb[]) {
  const sorted = inks.toSorted((a, b) => brightness(a) - brightness(b));
  return sorted.flatMap((dark, i) =>
    sorted.slice(i + 1).flatMap((light) => {
      const r = dark[0] - light[0],
        g = dark[1] - light[1],
        b = dark[2] - light[2];
      const length2 = r * r + g * g + b * b;
      return length2 ? [{ dark, light, r, g, b, length2 }] : [];
    }),
  );
}

type Segment = ReturnType<typeof segments>[number];

function share(pair: Segment, data: Uint8Array, i: number) {
  const { r, g, b, length2, light } = pair;
  return Math.max(
    0,
    Math.min(
      1,
      ((data[i]! - light[0]) * r + (data[i + 1]! - light[1]) * g + (data[i + 2]! - light[2]) * b) /
        length2,
    ),
  );
}

function closest(pairs: Segment[], data: Uint8Array, i: number) {
  let best = pairs[0]!;
  let distance = Infinity;
  for (const pair of pairs) {
    const t = share(pair, data, i);
    const { light, r, g, b } = pair;
    const d =
      (data[i]! - light[0] - t * r) ** 2 +
      (data[i + 1]! - light[1] - t * g) ** 2 +
      (data[i + 2]! - light[2] - t * b) ** 2;
    if (d < distance || (d === distance && pair.length2 < best.length2)) {
      best = pair;
      distance = d;
    }
  }
  return best;
}

// Neighbouring fills and paper samples stay out of the median so they
// cannot erase a thin shadow.
function medianShades({ width, data }: Raster, mask: Uint8Array) {
  const smooth = new Uint8Array(data);
  const samples = new Uint8Array(9);
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    const x = p % width;
    for (let c = 0; c < 3; c++) {
      let n = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const q = p + dy * width + dx;
          if (x + dx >= 0 && x + dx < width && mask[q]) samples[n++] = data[4 * q + c]!;
        }
      samples.subarray(0, n).sort();
      smooth[4 * p + c] = samples[n >> 1]!;
    }
  }
  return smooth;
}

export function convertShades(frame: Raster, mask: Uint8Array, inks: Rgb[], tolerance: number) {
  const { width, height, data } = frame;
  const pairs = segments(inks);
  const smooth = medianShades(frame, mask);
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    if (!pairs.length) {
      data.set(inks[0]!, 4 * p);
      continue;
    }
    // Choose the pair from the painted pixel. Filtering only affects its coverage.
    const pair = closest(pairs, data, 4 * p);
    const x = p % width,
      y = Math.floor(p / width);
    const center = share(pair, smooth, 4 * p);
    // Within one noisy fill, let the darkest local shade decide which
    // side of the threshold wins. Keep larger transitions for sampling.
    if ((center - SHADOW) ** 2 * pair.length2 <= tolerance ** 2) {
      let min = center,
        max = center;
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) {
          const q = p + dy * width + dx;
          if (x + dx < 0 || x + dx >= width || !mask[q]) continue;
          const value = share(pair, smooth, 4 * q);
          if ((value - SHADOW) ** 2 * pair.length2 > tolerance ** 2) continue;
          min = Math.min(min, value);
          max = Math.max(max, value);
        }
      if (min < SHADOW && max >= SHADOW && (max - min) ** 2 * pair.length2 <= tolerance ** 2) {
        data.set(pair.dark, 4 * p);
        continue;
      }
    }
    // Bilinear samples at the centres of a 3×3 subpixel grid, all on
    // the same segment. Average coverage, never dither the two inks.
    let dark = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const v = y + dy < 0 || y + dy >= height ? 0 : dy * width;
      for (let dx = -1; dx <= 1; dx++) {
        const u = x + dx < 0 || x + dx >= width ? 0 : dx;
        const horizontal = share(pair, smooth, 4 * (p + u));
        const vertical = share(pair, smooth, 4 * (p + v));
        const diagonal = share(pair, smooth, 4 * (p + u + v));
        if (4 * center + 2 * (horizontal + vertical) + diagonal >= 9 * SHADOW) dark++;
      }
    }
    for (let c = 0; c < 3; c++)
      data[4 * p + c] = Math.round((dark * pair.dark[c]! + (9 - dark) * pair.light[c]!) / 9);
  }
}
