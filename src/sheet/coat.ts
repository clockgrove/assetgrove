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
    solid: pixels(3, 3),
  };
}

export function colourId(data: ArrayLike<number>, i: number) {
  return (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!;
}

// Paint can drift slightly between the palette or approved view and the edit.
// Probe a bounded RGB neighbourhood even when the side has many distinct colours.
export function ownPaint(data: Uint8Array, i: number, key: PaintKey) {
  if (!key.own.size || chroma(data, i, key.index) > key.limit + 4) return false;
  if (key.own.has(colourId(data, i))) return true;
  const r = data[i]!,
    g = data[i + 1]!,
    b = data[i + 2]!;
  for (let a = Math.max(0, r - 2); a <= Math.min(255, r + 2); a++)
    for (let c = Math.max(0, g - 2); c <= Math.min(255, g + 2); c++)
      for (let d = Math.max(0, b - 2); d <= Math.min(255, b + 2); d++)
        if (key.own.has((a << 16) | (c << 8) | d)) return true;
  return false;
}

// A flat outline can lie exactly on a blend line. Look across the rim as well as along it.
export function solidPatch({ width, height, data }: Raster, p: number, size: number) {
  const x = p % width,
    y = Math.floor(p / width);
  for (let top = Math.max(0, y - size + 1); top <= Math.min(y, height - size); top++) {
    square: for (let left = Math.max(0, x - size + 1); left <= Math.min(x, width - size); left++) {
      for (let row = top; row < top + size; row++)
        for (let col = left; col < left + size; col++) {
          const q = row * width + col;
          if (
            data[4 * q + 3] !== 255 ||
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

export function excess(data: ArrayLike<number>, p: number, index: number) {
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
  // A whisker can be too narrow for a square sample. Across its width
  // there is only the same opaque paint and transparency on both sides.
  function solidLine(p: number) {
    const id = colourId(data, 4 * p);
    const x = p % width;
    function at(dx: number, dy: number) {
      if (x + dx < 0 || x + dx >= width) return -1;
      return p + dx + dy * width;
    }
    const same = (q: number) => data[4 * q + 3] === 255 && colourId(data, 4 * q) === id;
    function clear(dx: number, dy: number) {
      const q = at(dx, dy);
      return !data[4 * q + 3] || (same(q) && !data[4 * at(2 * dx, 2 * dy) + 3]);
    }
    // A flat band across a soft tuft can end at transparency. Require a
    // run along the silhouette as well as two pixels across the outline.
    function attached(dx: number, dy: number) {
      const d = depth[p]! - 1;
      for (let i = 1; i <= d; i++) if (!same(at(i * dx, i * dy))) return false;
      if (data[4 * at((d + 1) * dx, (d + 1) * dy) + 3]) return false;
      let run = 1;
      for (const sign of [-1, 1]) {
        for (let i = sign; ; i += sign) {
          const u = d * dx + i * dy,
            v = d * dy + i * dx;
          if (!same(at(u, v)) || data[4 * at(u + dx, v + dy) + 3]) break;
          if (++run >= distances.solid) return true;
        }
      }
      return false;
    }
    if (
      key.minimum &&
      solidPatch({ width, height, data }, p, 2) &&
      (attached(-1, 0) || attached(1, 0) || attached(0, -1) || attached(0, 1))
    )
      return true;
    return (
      depth[p] === 1 &&
      (((same(at(-1, 0)) || same(at(1, 0))) && clear(0, -1) && clear(0, 1)) ||
        ((same(at(0, -1)) || same(at(0, 1))) && clear(-1, 0) && clear(1, 0)))
    );
  }
  // Classify solid detail before any neighbour changes colour or coverage.
  // A thin limb may have no deep sample. Its clean antialiased edge still
  // matches the opaque paint beside it, even when the body is another colour.
  const patch = 1,
    marking = 2;
  const solid = new Uint8Array(n);
  for (let i = 0; i < head; i++) {
    const p = queue[i]!;
    if (data[4 * p + 3] !== 255) continue;
    const over = chroma(data, 4 * p, key.index) - key.limit;
    if (over > 0) {
      // A uniform turnaround marking below the refusal threshold can fill
      // the entire rim. A cast continuing into the inside still needs cleanup.
      if (
        key.minimum &&
        over < key.minimum &&
        colourId(data, 4 * p) !== colourId(data, 4 * root[p]!) &&
        solidPatch({ width, height, data }, p, distances.patch)
      )
        solid[p] = marking;
      continue;
    }
    if ((key.minimum || depth[p] === 1) && solidLine(p)) solid[p] = marking;
    else if (solidPatch({ width, height, data }, p, distances.solid)) solid[p] = patch;
  }
  function matchesSolid(p: number) {
    let matches = false;
    neighbours(p, (t) => {
      if (solid[t] && colourId(data, 4 * t) === colourId(data, 4 * p)) matches = true;
    });
    return matches;
  }
  for (let i = 0; i < head; i++) {
    const p = queue[i]!,
      q = root[p]!;
    const offset = 4 * p;
    const value = excess(data, p, key.index);
    const allowed = allowance(q);
    if (value <= allowed || ownPaint(data, offset, key)) continue;
    const share = (value - allowed) / (255 - allowed);
    if (
      solid[p] === marking ||
      (share >= 0.1 && (solid[p] || (data[offset + 3] !== 255 && matchesSolid(p))))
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
