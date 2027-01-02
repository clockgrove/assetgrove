import { decodePng, parseHex, type Raster } from "./image/raster.ts";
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

function bin(data: Uint8Array, i: number) {
  return ((data[i]! >> 3) << 10) | ((data[i + 1]! >> 3) << 5) | (data[i + 2]! >> 3);
}

export function lightingInks(bytes: Uint8Array, palette: string[]) {
  const flat = decodePng(bytes);
  const inks = palette.map((hex) => parseHex(hex));

  function measure({ data }: Raster) {
    let distance = 0;
    const fill = new Uint8Array(data.length / 4);
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i]!,
        g = data[i + 1]!,
        b = data[i + 2]!;
      let nearest = Infinity;
      for (const ink of inks) {
        const d = (r - ink[0]) ** 2 + (g - ink[1]) ** 2 + (b - ink[2]) ** 2;
        nearest = Math.min(nearest, d);
        if (nearest <= TOLERANCE ** 2) break;
      }
      if (nearest <= TOLERANCE ** 2) {
        fill[i / 4] = 1;
        continue;
      }
      distance += Math.sqrt(nearest) - TOLERANCE;
    }
    return { distance, fill };
  }

  const original = measure(flat);

  return {
    originalDistance: () => original.distance,
    compare(lit: Uint8Array) {
      const frame = decodePng(lit);
      const { data } = frame;
      const { distance, fill } = measure(frame);
      // Match changed grain across the frame. An unchanged pixel cannot
      // also explain a second occurrence of its colour somewhere else.
      const before = new Uint32Array(32 ** 3);
      const after = new Uint32Array(before.length);
      let hasGrain = false;
      for (let i = 0; i < data.length; i += 4) {
        if (fill[i / 4] && original.fill[i / 4]) continue;
        const change =
          (data[i]! - flat.data[i]!) ** 2 +
          (data[i + 1]! - flat.data[i + 1]!) ** 2 +
          (data[i + 2]! - flat.data[i + 2]!) ** 2;
        if (change <= TOLERANCE ** 2) continue;
        if (!original.fill[i / 4] && !softEdge(flat, original.fill, i / 4)) {
          before[bin(flat.data, i)]!++;
          hasGrain = true;
        }
        if (!fill[i / 4] && !softEdge(frame, fill, i / 4)) after[bin(data, i)]!++;
      }
      let added = 0;
      // For independent samples of the same grain, each occurrence is
      // equally likely in either frame. The difference then has variance
      // before + after. Allow five standard deviations across many bins.
      for (let i = 0; i < after.length; i++) {
        const excess = after[i]! - before[i]!;
        if (excess <= 0) continue;
        if (!hasGrain || excess > 5 * Math.sqrt(before[i]! + after[i]!)) added += excess;
      }
      const reason: Reason = {
        check: "lighting-inks",
        passed: added === 0,
        source: "deterministic",
        reason: added
          ? `${added} changed pixels use shades outside the palette. Replace them with the listed inks.`
          : "No new shades outside the palette.",
      };
      return { distance, reason };
    },
  };
}
