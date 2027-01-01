import type { SceneFault } from "../types.ts";
import type { LayerPiece } from "./layers.ts";
import { createRaster, type Raster } from "./raster.ts";

class Samples {
  bins = new Uint32Array(256);
  count = 0;

  add(value: number) {
    this.bins[value]!++;
    this.count++;
  }

  at(rank: number) {
    for (const [value, count] of this.bins.entries()) {
      if (rank < count) return value;
      rank -= count;
    }
    return 0;
  }

  median() {
    return (this.at(Math.floor((this.count - 1) / 2)) + this.at(Math.floor(this.count / 2))) / 2;
  }
}

function grey({ data }: Raster, p: number) {
  const i = 4 * p;
  return Math.round((data[i]! + data[i + 1]! + data[i + 2]!) / 3);
}

function paint({ data }: Raster, p: number, value: number) {
  const i = 4 * p;
  data[i] = data[i + 1] = data[i + 2] = value;
  data[i + 3] = 255;
}

function groundMask(depth: Raster, visible: Uint8Array, faults: SceneFault[]) {
  const { width, height, data } = depth;
  const ground = createRaster(width, height);
  // Test on either side of the pixel so the first and last floor rows
  // still qualify. A step edge cannot supply three comparable rises.
  const step = Math.max(1, Math.round(height / 32));
  function ramp(p: number, direction: number, span = step): boolean {
    const stride = direction * span * width;
    if (p + 3 * stride < 0 || p + 3 * stride >= visible.length) return false;
    // Shallow quantised ramps need a longer baseline to clear byte noise.
    const total = direction * (data[4 * (p + 3 * stride)]! - data[4 * p]!);
    if (total < 9) return span < 4 * step && ramp(p, direction, span * 2);
    let min = 256,
      max = 0;
    for (let i = 0; i < 3; i++, p += stride) {
      if (visible[p + stride]) return false;
      const rise = direction * (data[4 * (p + stride)]! - data[4 * p]!);
      if (rise <= 2) return false;
      if (span > 1) {
        const mid = p + direction * Math.floor(span / 2) * width;
        const change = direction * (data[4 * mid]! - data[4 * p]!);
        if (visible[mid] || Math.abs(change - (rise * Math.floor(span / 2)) / span) > 2 + rise / 4)
          return false;
      }
      min = Math.min(min, rise);
      max = Math.max(max, rise);
    }
    return max <= 2 * min + 2;
  }
  let first: number | undefined;
  let last = 0;
  let rows = 0;
  for (let y = 0; y < height; y++) {
    const row = new Samples();
    for (let p = y * width; p < (y + 1) * width; p++)
      if (!visible[p] && (ramp(p, 1) || ramp(p, -1))) row.add(data[4 * p]!);
    const supported = row.count >= Math.max(1, Math.ceil(width / 100));
    const level = row.median();
    if (supported) {
      first ??= level;
      last = level;
      rows++;
    }
    for (let p = y * width; p < (y + 1) * width; p++) {
      const matches = supported && !visible[p] && Math.abs(data[4 * p]! - level) <= 3;
      paint(ground, p, matches ? 255 : 0);
    }
  }
  if (first === undefined || last <= first || rows < 3 * step)
    faults.push({ name: "ground", detail: "ground does not get nearer toward the viewer" });
  return ground;
}

export function sceneMirror(mirrorEdit: Raster) {
  const { width, height } = mirrorEdit;
  const mirror = createRaster(width, height);
  let nonblack = 0;
  let greys = 0;
  for (let p = 0; p < width * height; p++) {
    const mask = grey(mirrorEdit, p);
    if (mask >= 25) {
      nonblack++;
      if (mask <= 230) greys++;
    }
    paint(mirror, p, mask >= 128 ? 255 : 0);
  }

  const faults: SceneFault[] = [];
  if (4 * greys > nonblack)
    faults.push({ name: "mirror", detail: "more than a quarter of nonblack pixels are grey" });
  return { mirror, faults };
}

export function sceneDepth(
  depthEdit: Raster,
  mirrorEdit: Raster,
  pieces: LayerPiece[],
  visible: Uint8Array,
) {
  const { width, height } = depthEdit;
  const depth = createRaster(width, height);
  const samples: Samples[] = [];
  for (const piece of pieces) samples[piece.depth] = new Samples();
  for (let p = 0; p < width * height; p++) {
    const value = grey(depthEdit, p);
    paint(depth, p, value);
    if (visible[p]) samples[visible[p]! - 1]!.add(value);
  }
  const { mirror, faults } = sceneMirror(mirrorEdit);
  const depths: number[] = [];
  for (const piece of pieces) {
    const values = samples[piece.depth]!;
    const trim = Math.floor(values.count / 10);
    if (!values.count)
      faults.push({ name: "depth", detail: piece.name + ": no visible depth samples" });
    else if (values.at(values.count - 1 - trim) - values.at(trim) > 0.15 * 255)
      faults.push({
        name: "depth",
        detail: piece.name + ": depth spread exceeds 0.15 over the middle 80%",
      });
    depths[piece.depth] = values.median() / 255;
  }
  const ground = groundMask(depth, visible, faults);
  return { depth, mirror, ground, depths, faults };
}
