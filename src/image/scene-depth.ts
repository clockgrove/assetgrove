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

function groundMask(depth: Raster, visible: Uint8Array, faults: string[]) {
  const { width, height, data } = depth;
  const ground = createRaster(width, height);
  // Look across several rows so quantized ramps still have a slope. Flat
  // vertical walls then have no vote even when they occupy most of a row.
  const step = Math.max(1, Math.round(height / 32));
  let risingRows = 0;
  let rising = 0;
  let falling = 0;
  for (let y = 0; y < height; y++) {
    const row = new Samples();
    const above = Math.max(0, y - step) * width;
    const below = Math.min(height - 1, y + step) * width;
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (visible[p] || visible[above + x] || visible[below + x]) continue;
      const change = data[4 * (below + x)]! - data[4 * (above + x)]!;
      if (change < 0) falling++;
      if (change > 0) {
        rising++;
        row.add(data[4 * p]!);
      }
    }
    if (row.count) risingRows++;
    const level = row.median();
    for (let p = y * width; p < (y + 1) * width; p++) {
      const matches = row.count && !visible[p] && Math.abs(data[4 * p]! - level) <= 3;
      paint(ground, p, matches ? 255 : 0);
    }
  }
  // One horizontal boundary alone affects at most two steps of rows.
  if (rising <= falling || risingRows < Math.min(height, 2 * step + 1))
    faults.push("depth: ground does not get nearer toward the viewer");
  return ground;
}

export function sceneDepth(
  depthEdit: Raster,
  mirrorEdit: Raster,
  pieces: LayerPiece[],
  visible: Uint8Array,
) {
  const { width, height } = depthEdit;
  const depth = createRaster(width, height);
  const mirror = createRaster(width, height);
  const samples: Samples[] = [];
  for (const piece of pieces) samples[piece.depth] = new Samples();
  let nonblack = 0;
  let greys = 0;
  for (let p = 0; p < width * height; p++) {
    const value = grey(depthEdit, p);
    paint(depth, p, value);
    if (visible[p]) samples[visible[p]! - 1]!.add(value);
    const mask = grey(mirrorEdit, p);
    if (mask >= 25) {
      nonblack++;
      if (mask <= 230) greys++;
    }
    paint(mirror, p, mask >= 128 ? 255 : 0);
  }

  const faults: string[] = [];
  if (4 * greys > nonblack) faults.push("mirror: more than a quarter of nonblack pixels are grey");
  const depths: number[] = [];
  for (const piece of pieces) {
    const values = samples[piece.depth]!;
    const trim = Math.floor(values.count / 10);
    if (!values.count) faults.push(piece.name + ": no visible depth samples");
    else if (values.at(values.count - 1 - trim) - values.at(trim) > 0.15 * 255)
      faults.push(piece.name + ": depth spread exceeds 0.15 over the middle 80%");
    depths[piece.depth] = values.median() / 255;
  }
  const ground = groundMask(depth, visible, faults);
  return { depth, mirror, ground, depths, faults };
}
