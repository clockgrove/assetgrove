import type { Box } from "../types.ts";
import type { Raster } from "./raster.ts";

// Average before differencing so fine texture and individual rain streaks contribute little.
// Keep the two directions separate and use premultiplied colour to ignore invisible RGB.
function edges({ width, height, data }: Raster) {
  const w = Math.min(width, 24),
    h = Math.min(height, 24);
  const cells = new Float64Array(w * h * 4);
  const counts = new Uint32Array(w * h);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const cell = Math.floor((y * h) / height) * w + Math.floor((x * w) / width);
      counts[cell]!++;
      const p = (y * width + x) * 4;
      const alpha = data[p + 3]!;
      for (let c = 0; c < 3; c++) cells[cell * 4 + c]! += (data[p + c]! * alpha) / 255;
      cells[cell * 4 + 3]! += alpha;
    }
  const result: number[] = [];
  for (let i = 0; i < cells.length; i++) {
    const cell = Math.floor(i / 4);
    cells[i]! /= counts[cell]!;
    if (cell % w) result.push(cells[i]! - cells[i - 4]!);
    if (cell >= w) result.push(cells[i]! - cells[i - 4 * w]!);
  }
  return result;
}

/** Cosine distance ignores uniform changes of exposure. Compare only equal-sized rasters. */
export function layoutDrift(source: Raster, edited: Raster) {
  const a = edges(source),
    b = edges(edited);
  let aa = 0,
    bb = 0,
    ab = 0;
  for (const [i, x] of a.entries()) {
    const y = b[i]!;
    aa += x * x;
    bb += y * y;
    ab += x * y;
  }
  if (!aa || !bb) return aa === bb ? 0 : 1;
  return Math.max(0, 1 - ab / Math.sqrt(aa * bb));
}

export function restoreWords(source: Raster, edited: Raster, boxes: Box[]) {
  for (const { x, y, width, height } of boxes) {
    for (let row = y; row < y + height; row++) {
      const start = (row * source.width + x) * 4;
      edited.data.set(source.data.subarray(start, start + width * 4), start);
    }
  }
}

// Midpoint between the worst unchanged scene and the closest shifted scene, measured as in
// weather-layout.test.ts on the full-size scenes of test/fixtures/turnaround-subject.
export const MAX_LAYOUT_DRIFT = (0.013665659993057355 + 0.33905894596017183) / 2;
