import type { Raster } from "../image/raster.ts";
import type { Size } from "../types.ts";
import type { PaintKey } from "./key.ts";

export function coatDistances({ width, height }: Size) {
  const scale = Math.sqrt((width * height) / (1248 * 832));
  const pixels = (n: number, min = 1) => Math.max(min, Math.round(n * scale));
  return {
    rim: pixels(8, 2),
    alpha: pixels(2),
    patch: pixels(8, 4),
    sample: pixels(12, 4),
    local: pixels(4, 2),
    cast: pixels(3),
  };
}

export function colourId(data: ArrayLike<number>, i: number) {
  return (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!;
}

// A flat outline can lie exactly on a blend line. Look across the rim as well as along it.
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

export function chroma(data: ArrayLike<number>, i: number, key: number) {
  const a = data[i + (key % 3)]!,
    b = data[i + ((key + 1) % 3)]!,
    c = data[i + ((key + 2) % 3)]!;
  return key < 3 ? a - Math.max(b, c) : Math.min(b, c) - a;
}

function excess(data: Uint8Array, p: number, index: number) {
  const i = 4 * p;
  const d =
    data[i + (index % 3)]! - (data[i + ((index + 1) % 3)]! + data[i + ((index + 2) % 3)]!) / 2;
  return index < 3 ? d : -d;
}

// Grow inward from transparency, then walk the wave in reverse to carry
// the nearest inside sample along narrow hairs with no interior of their own.
export function coatEdge(
  { width, height, data }: Raster,
  key: PaintKey,
  distances: ReturnType<typeof coatDistances>,
) {
  const { rim, alpha, local } = distances;
  const n = width * height;
  const depth = new Uint32Array(n);
  const queue = new Int32Array(n);
  let end = 0;
  for (let p = 0; p < n; p++) {
    if (!data[4 * p + 3]) continue;
    if (
      (p % width && !data[4 * p - 1]) ||
      (p % width !== width - 1 && !data[4 * p + 7]) ||
      (p >= width && !data[4 * (p - width) + 3]) ||
      (p < n - width && !data[4 * (p + width) + 3])
    ) {
      depth[p] = 1;
      queue[end++] = p;
    }
  }
  function neighbours(p: number, visit: (q: number) => void) {
    const x = p % width;
    for (let row = p - width; row <= p + width; row += width) {
      if (row < 0 || row >= n) continue;
      if (x) visit(row - 1);
      visit(row);
      if (x < width - 1) visit(row + 1);
    }
  }
  for (let i = 0; i < end; i++) {
    const p = queue[i]!;
    if (depth[p]! >= rim) break;
    neighbours(p, (q) => {
      if (!depth[q] && data[4 * q + 3]) {
        depth[q] = depth[p]! + 1;
        queue[end++] = q;
      }
    });
  }
  // Twice the signed excess retains half-levels in integer bins from -510 to 510.
  const counts = new Uint32Array(1021);
  let total = 0;
  const inside = (p: number) => !depth[p] && data[4 * p + 3] === 255;
  for (let p = 0; p < n; p++) {
    if (!inside(p)) continue;
    const bin = 510 + 2 * excess(data, p, key.index);
    counts[bin] = counts[bin]! + 1;
    total++;
  }
  if (!total) return depth.fill(0);
  let rank = Math.ceil(total * 0.995),
    bin = 0;
  while (rank > counts[bin]!) {
    rank -= counts[bin]!;
    bin++;
  }
  const ceiling = (bin - 510) / 2;
  const root = new Int32Array(n).fill(-1);
  // Reuse the queue for the outward pass. Each edge pixel takes one root.
  let head = 0;
  for (let i = 0; i < end; i++) {
    const p = queue[i]!;
    if (depth[p] !== rim) continue;
    neighbours(p, (q) => {
      if (inside(q)) root[p] = q;
    });
    if (root[p] !== -1) queue[head++] = p;
  }
  for (let i = 0; i < head; i++) {
    const p = queue[i]!;
    neighbours(p, (q) => {
      if (depth[q] && root[q] === -1) {
        root[q] = root[p]!;
        queue[head++] = q;
      }
    });
  }
  const allowances = new Map<number, number>();
  function allowance(q: number) {
    const cached = allowances.get(q);
    if (cached !== undefined) return cached;
    const samples: number[] = [];
    const x = q % width,
      y = Math.floor(q / width);
    for (let row = Math.max(0, y - local); row <= Math.min(height - 1, y + local); row++)
      for (let col = Math.max(0, x - local); col <= Math.min(width - 1, x + local); col++) {
        const t = row * width + col;
        if (inside(t)) samples.push(excess(data, t, key.index));
      }
    samples.sort((a, b) => a - b);
    const allowed = Math.min(ceiling, samples[samples.length >> 1]! + 6);
    allowances.set(q, allowed);
    return allowed;
  }
  for (let i = 0; i < head; i++) {
    const p = queue[i]!,
      q = root[p]!;
    const offset = 4 * p;
    if (data[offset + 3] === 255 && key.own.has(colourId(data, offset))) continue;
    const value = excess(data, p, key.index);
    const allowed = allowance(q);
    if (value <= allowed) continue;
    const share = (value - allowed) / (255 - allowed);
    if (
      data[offset + 3] === 255 &&
      share >= 0.1 &&
      chroma(data, offset, key.index) <= key.limit &&
      solidPatch({ width, height, data }, p)
    )
      continue;
    // A contrasting solid marking cannot be explained by adding ground to the coat.
    if (
      data[offset + 3] === 255 &&
      value <= key.limit + 50 &&
      [0, 1, 2].some(
        (c) =>
          Math.abs(data[offset + c]! - (data[4 * q + c]! * (1 - share) + key.rgb[c]! * share)) > 24,
      )
    )
      continue;
    if (share >= 0.9) {
      data[offset + 3] = 0;
      continue;
    }
    for (let c = 0; c < 3; c++)
      data[offset + c] = Math.max(
        0,
        Math.min(255, Math.round((data[offset + c]! - share * key.rgb[c]!) / (1 - share))),
      );
    if (depth[p]! <= alpha)
      data[offset + 3] = Math.min(data[offset + 3]!, Math.round(255 * (1 - share)));
  }
  // Isolated parts without a solid core still need ordinary key removal.
  for (let p = 0; p < n; p++) if (root[p] === -1) depth[p] = 0;
  return depth;
}
