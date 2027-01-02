import { decodePng, parseHex, type Raster } from "./image/raster.ts";
import { convertShades, Shade } from "./relight-shades.ts";
import type { Reason } from "./types.ts";

// Ignore small RGB fluctuations in a painted fill or in existing paper grain.
const TOLERANCE = 16;

// A transition needs ink fills on opposite sides. A broad tint can lie on
// the same RGB segment, but has no such pair of nearby endpoints.
function softEdge({ data, width, height }: Raster, fill: Uint8Array, pixel: number) {
  const x = pixel % width;
  const y = Math.floor(pixel / width);
  const i = pixel * 4;
  for (const [dx, dy] of directions) {
    function endpoint(sign: number) {
      for (let step = 1; step <= 2; step++) {
        const u = x + sign * dx * step;
        const v = y + sign * dy * step;
        if (u < 0 || u >= width || v < 0 || v >= height) break;
        const j = v * width + u;
        if (fill[j]) return j * 4;
      }
      return undefined;
    }
    const a = endpoint(-1);
    const b = endpoint(1);
    if (a === undefined || b === undefined) continue;
    const dr = data[b]! - data[a]!;
    const dg = data[b + 1]! - data[a + 1]!;
    const db = data[b + 2]! - data[a + 2]!;
    const r = data[i]! - data[a]!;
    const g = data[i + 1]! - data[a + 1]!;
    const blue = data[i + 2]! - data[a + 2]!;
    const t = (r * dr + g * dg + blue * db) / (dr ** 2 + dg ** 2 + db ** 2);
    if (
      t > 0 &&
      t < 1 &&
      (r - t * dr) ** 2 + (g - t * dg) ** 2 + (blue - t * db) ** 2 <= TOLERANCE ** 2
    )
      return true;
  }
  return false;
}

const directions = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
] as const;

// An area has shade all around it. Next to an ink it is that ink's edge.
function inArea({ width, height }: Raster, fill: Uint8Array, pixel: number) {
  const x = pixel % width;
  const y = Math.floor(pixel / width);
  for (let v = Math.max(0, y - 2); v <= Math.min(height - 1, y + 2); v++)
    for (let u = Math.max(0, x - 2); u <= Math.min(width - 1, x + 2); u++)
      if (fill[v * width + u]) return false;
  return true;
}

// A thin line may consist entirely of blends. Restore its centre ink
// where there are no supporting fills. Each new fill can obscure a more
// distant endpoint, so revisit the pixels that can see it, once per fill.
function checkEdges(frame: Raster, fill: Uint8Array, mask: Uint8Array, endpoints: Uint8Array) {
  const { data, width, height } = frame;
  const changed: number[] = [];
  function check(p: number) {
    if (!mask[p] || fill[p] || softEdge(frame, fill, p)) return;
    data.set(endpoints.subarray(4 * p, 4 * p + 3), 4 * p);
    fill[p] = 1;
    changed.push(p);
  }
  for (let p = 0; p < mask.length; p++) check(p);
  while (changed.length) {
    const p = changed.pop()!;
    const x = p % width,
      y = Math.floor(p / width);
    // Only an adjacent pixel can lose sight of a fill two steps away.
    for (const [dx, dy] of directions)
      for (const sign of [-1, 1]) {
        const u = x + sign * dx,
          v = y + sign * dy;
        if (u >= 0 && u < width && v >= 0 && v < height) check(v * width + u);
      }
  }
}

function bin(data: Uint8Array, i: number) {
  return ((data[i]! >> 3) << 10) | ((data[i + 1]! >> 3) << 5) | (data[i + 2]! >> 3);
}

export function lightingInks(bytes: Uint8Array, palette: string[]) {
  const flat = decodePng(bytes);
  const inks = palette.map((hex) => parseHex(hex));

  function fills({ data }: Raster) {
    const fill = new Uint8Array(data.length / 4);
    for (let i = 0; i < data.length; i += 4) {
      for (const [r, g, b] of inks) {
        if (
          (data[i]! - r) ** 2 + (data[i + 1]! - g) ** 2 + (data[i + 2]! - b) ** 2 <=
          TOLERANCE ** 2
        ) {
          fill[i / 4] = 1;
          break;
        }
      }
    }
    return fill;
  }

  const original = fills(flat);

  function shades(frame: Raster, areasOnly = false) {
    const { data } = frame;
    const fill = fills(frame);
    const mask = new Uint8Array(fill.length);
    // Match changed grain across the frame. An unchanged pixel cannot
    // also explain a second occurrence of its colour somewhere else.
    const before = new Uint32Array(32 ** 3);
    const after = new Uint32Array(before.length);
    let hasGrain = false;
    for (let i = 0; i < data.length; i += 4) {
      if (fill[i / 4] && original[i / 4]) continue;
      const change =
        (data[i]! - flat.data[i]!) ** 2 +
        (data[i + 1]! - flat.data[i + 1]!) ** 2 +
        (data[i + 2]! - flat.data[i + 2]!) ** 2;
      if (change <= TOLERANCE ** 2) continue;
      if (!original[i / 4] && !softEdge(flat, original, i / 4)) {
        before[bin(flat.data, i)]!++;
        hasGrain = true;
      }
      if (fill[i / 4]) continue;
      if (softEdge(frame, fill, i / 4) || (areasOnly && !inArea(frame, fill, i / 4)))
        mask[i / 4] = Shade.edge;
      else {
        after[bin(data, i)]!++;
        mask[i / 4] = Shade.sparse;
      }
    }
    let added = 0;
    // For independent samples of the same grain, each occurrence is
    // equally likely in either frame. The difference then has variance
    // before + after. Allow five standard deviations across many bins.
    for (let i = 0; i < after.length; i++) {
      const excess = after[i]! - before[i]!;
      if (excess > 0 && (!hasGrain || excess > 5 * Math.sqrt(before[i]! + after[i]!)))
        added += excess;
      else after[i] = 0;
    }
    return { added, mask, after };
  }

  // A bin identifies a new colour, not its location. Check the local mean
  // change on grainy paper. A dense patch of new paint also owns the noise
  // samples that happen to fall within the ink or unchanged allowances.
  function locate(frame: Raster, mask: Uint8Array, after: Uint32Array) {
    const { width, height, data } = frame;
    const candidates = mask.slice();
    const radius = 5;
    for (let y = 0; y < height; y++) {
      let red = 0,
        green = 0,
        blue = 0,
        paint = 0,
        paper = 0,
        n = 0;
      function column(x: number, sign: number) {
        if (x < 0 || x >= width) return;
        for (let v = Math.max(0, y - radius); v <= Math.min(height - 1, y + radius); v++) {
          const q = v * width + x,
            i = 4 * q;
          n += sign;
          if (!original[q]) paper += sign;
          if (candidates[q] === Shade.sparse) paint += sign;
          red += sign * (data[i]! - flat.data[i]!);
          green += sign * (data[i + 1]! - flat.data[i + 1]!);
          blue += sign * (data[i + 2]! - flat.data[i + 2]!);
        }
      }
      for (let x = 0; x < radius; x++) column(x, 1);
      for (let x = 0; x < width; x++) {
        column(x + radius, 1);
        column(x - radius - 1, -1);
        const p = y * width + x;
        if (paper > 0 && red ** 2 + green ** 2 + blue ** 2 <= (n * TOLERANCE) ** 2) {
          mask[p] = 0;
          continue;
        }
        if (candidates[p] === Shade.sparse && after[bin(data, 4 * p)]) mask[p] = Shade.added;
        else if (paint * 2 > n) mask[p] = Shade.sparse;
      }
    }
  }

  return {
    convert(frame: Raster, mapToPalette = false) {
      const { added, mask, after } = shades(frame);
      if (!added) return false;
      locate(frame, mask, after);
      const endpoints = convertShades(frame, mask, inks, TOLERANCE, mapToPalette);
      if (endpoints) checkEdges(frame, fills(frame), mask, endpoints);
      return true;
    },
    compare(lit: Uint8Array): Reason {
      const { added } = shades(decodePng(lit), true);
      return {
        check: "lighting-inks",
        passed: added === 0,
        source: "deterministic",
        reason: added
          ? `${added} changed pixels use shades outside the palette. Replace them with the listed inks.`
          : "No new shades outside the palette.",
      };
    },
  };
}
