import type { Raster } from "./image/raster.ts";
import type { Rgb } from "./types.ts";

export const Shade = { sparse: 1, added: 2, selected: 3, edge: 4 } as const;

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
      if (!length2) return [];
      // Compare against the quarter shade as it can actually be painted
      // in 8-bit RGB (e.g. 75% of 50 is stored as 38).
      const threshold = Math.min(
        SHADOW,
        (Math.round(SHADOW * r) * r + Math.round(SHADOW * g) * g + Math.round(SHADOW * b) * b) /
          length2,
      );
      return [{ dark, light, r, g, b, length2, threshold }];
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
  const uniform = new Uint8Array(mask.length);
  const samples = new Uint8Array(9);
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p] || mask[p] === Shade.edge) continue;
    const x = p % width;
    uniform[p] = 1;
    for (let c = 0; c < 3; c++) {
      let n = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const q = p + dy * width + dx;
          if (x + dx >= 0 && x + dx < width && mask[q] && mask[q] !== Shade.edge)
            samples[n++] = data[4 * q + c]!;
        }
      samples.subarray(0, n).sort();
      if (samples[0] !== samples[n - 1]) uniform[p] = 0;
      smooth[4 * p + c] = samples[n >> 1]!;
    }
  }
  return { smooth, uniform };
}

function distance(data: Uint8Array, p: number, q: number) {
  let d = 0;
  for (let c = 0; c < 3; c++) d += (data[4 * p + c]! - data[4 * q + c]!) ** 2;
  return d;
}

// Average the filtered samples on a ramp without crossing a painted boundary.
function ramp(
  { width, data }: Raster,
  smooth: Uint8Array,
  mask: Uint8Array,
  p: number,
  limit: number,
) {
  const x = p % width;
  const rgb = [0, 0, 0];
  let n = 0;
  for (let dy = -2; dy <= 2; dy++)
    for (let dx = -2; dx <= 2; dx++) {
      const q = p + dy * width + dx;
      if (
        x + dx < 0 ||
        x + dx >= width ||
        mask[q] !== Shade.selected ||
        distance(smooth, p, q) > limit
      )
        continue;
      for (let c = 0; c < 3; c++) rgb[c]! += smooth[4 * q + c]!;
      n++;
    }
  for (let c = 0; c < 3; c++) data[4 * p + c] = Math.round(rgb[c]! / n);
}

// Compare local averages rather than raw grain. Two nearby tints can
// have overlapping noise distributions but distinct patch colours.
const PATCH = 32;
const REACH = 3;

function patch() {
  return { sum: [0, 0, 0], count: 0, squares: 0, differences: 0, edges: 0, mean: [] as number[] };
}
type Patch = ReturnType<typeof patch>;

function pool(patches: Map<number, Patch>, stride: number) {
  for (const part of patches.values()) {
    const mean = part.sum.map((v) => v / part.count);
    const variance = part.squares / part.count - mean.reduce((n, v) => n + v * v, 0);
    // A gradient has much lower local variation than a noisy fill.
    if (part.edges && part.differences / part.edges >= variance) part.mean = mean;
  }
  const colours = new Map<number, number[]>();
  for (const [key, part] of patches) {
    if (!part.mean.length) continue;
    const sum = [0, 0, 0];
    let count = 0;
    for (let y = -REACH; y <= REACH; y++)
      for (let x = -REACH; x <= REACH; x++) {
        const other = patches.get(key + y * stride + x);
        if (
          !other?.mean.length ||
          part.mean.reduce((d, v, c) => d + (v - other.mean[c]!) ** 2, 0) > 5 ** 2
        )
          continue;
        for (let c = 0; c < 3; c++) sum[c]! += other.sum[c]!;
        count += other.count;
      }
    colours.set(
      key,
      sum.map((v) => Math.round(v / count)),
    );
  }
  return colours;
}

// A significant bin brings the sparse tails of its fill with it,
// leaving separate grain alone. Each pixel enters the queue at most once.
function smoothAreas(frame: Raster, mask: Uint8Array, tolerance: number) {
  const { width, data } = frame;
  const { smooth, uniform } = medianShades(frame, mask);
  const limit = (2 * tolerance) ** 2;
  const queue = new Uint32Array(mask.length);
  // Pad rows so a patch near an edge cannot sample the other side.
  const stride = Math.ceil(width / PATCH) + REACH;
  const key = (p: number) =>
    Math.floor(p / (width * PATCH)) * stride + Math.floor((p % width) / PATCH);
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== Shade.added) continue;
    let count = 1;
    queue[0] = start;
    mask[start] = Shade.selected;
    const patches = new Map<number, Patch>();
    for (let head = 0; head < count; head++) {
      const p = queue[head]!;
      const k = key(p);
      let part = patches.get(k);
      if (!part) {
        part = patch();
        patches.set(k, part);
      }
      part.count++;
      for (let c = 0; c < 3; c++) {
        const v = data[4 * p + c]!;
        part.sum[c]! += v;
        part.squares += v * v;
      }
      const x = p % width;
      // Scaling correlates adjacent grain samples. Measure variation
      // a filter width away, still within the same colour neighbourhood.
      for (const q of [p + 5 * width, x + 5 < width ? p + 5 : -1]) {
        if (!mask[q] || mask[q] === Shade.edge || distance(smooth, p, q) > limit) continue;
        part.differences += distance(data, p, q);
        part.edges++;
      }
      for (const q of [p - width, p + width, x > 0 ? p - 1 : -1, x + 1 < width ? p + 1 : -1]) {
        if (!mask[q] || mask[q] === Shade.edge || distance(smooth, p, q) > limit) continue;
        if (mask[q] === Shade.selected) continue;
        mask[q] = Shade.selected;
        queue[count++] = q;
      }
    }
    const colours = pool(patches, stride);
    for (let j = 0; j < count; j++) {
      const p = queue[j]!;
      // An exact plateau beside grain can lie just across the threshold.
      if (uniform[p]) continue;
      ramp(frame, smooth, mask, p, limit);
      // A small object can be connected to a much larger ground by
      // a soft ramp. Only pool samples close to the region colour.
      const mean = colours.get(key(p));
      if (mean && mean.reduce((d, v, c) => d + (data[4 * p + c]! - v) ** 2, 0) <= tolerance ** 2)
        data.set(mean, 4 * p);
    }
  }
  for (let p = 0; p < mask.length; p++) if (mask[p] === Shade.sparse) mask[p] = 0;
  smooth.set(data);
  return smooth;
}

export function convertShades(
  frame: Raster,
  mask: Uint8Array,
  inks: Rgb[],
  tolerance: number,
  mapToPalette: boolean,
) {
  const { width, height, data } = frame;
  const pairs = segments(inks);
  const smooth = smoothAreas(frame, mask, tolerance);
  const endpoints = mapToPalette ? undefined : new Uint8Array(data.length);
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    if (!pairs.length) {
      endpoints?.set(inks[0]!, 4 * p);
      if (mask[p] !== Shade.edge) data.set(inks[0]!, 4 * p);
      continue;
    }
    const pair = closest(pairs, smooth, 4 * p);
    const x = p % width,
      y = Math.floor(p / width);
    const center = share(pair, smooth, 4 * p);
    const ink = center >= pair.threshold ? pair.dark : pair.light;
    // A later nearest-ink mapping can send an intermediate colour to a third ink.
    if (!endpoints) {
      data.set(ink, 4 * p);
      continue;
    }
    endpoints.set(ink, 4 * p);
    if (mask[p] === Shade.edge) continue;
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
        if (4 * center + 2 * (horizontal + vertical) + diagonal >= 9 * pair.threshold) dark++;
      }
    }
    for (let c = 0; c < 3; c++)
      data[4 * p + c] = Math.round((dark * pair.dark[c]! + (9 - dark) * pair.light[c]!) / 9);
  }
  return endpoints;
}
