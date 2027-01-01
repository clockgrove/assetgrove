import { InputError } from "../errors.ts";
import { opaqueBox, type Raster } from "../image/raster.ts";
import type { Layer, Point } from "./runtime.ts";
export const threshold = 128;
export function bounds(image: Raster) {
  const box = opaqueBox(image, undefined, threshold);
  if (!box) throw new InputError("Empty puppet part");
  return box;
}
export function painted(image: Raster, x: number, y: number) {
  return (
    x >= 0 &&
    x < image.width &&
    y >= 0 &&
    y < image.height &&
    (image.data[(Math.floor(y) * image.width + Math.floor(x)) * 4 + 3] ?? 0) >= threshold
  );
}

export function transform(l: Layer, x: number, y: number) {
  const cos = Math.cos(l.angle) * l.scale,
    sin = Math.sin(l.angle) * l.scale;
  return { x: l.x + x * cos - y * sin, y: l.y + x * sin + y * cos };
}
export function sample(image: Raster, l: Layer, p: Point) {
  const dx = (p.x - l.x) / l.scale,
    dy = (p.y - l.y) / l.scale;
  const cos = Math.cos(l.angle),
    sin = Math.sin(l.angle);
  return painted(image, dx * cos + dy * sin, dy * cos - dx * sin);
}

// Squared Euclidean distance to the selected pixels. After the row scans,
// each row offers a parabola of cost horizontal² + (y-row)² in its column.
// Keep the rows on the lower envelope and where each takes over.
export function distances(
  { width, height }: Pick<Raster, "width" | "height">,
  selected: (pixel: number) => boolean,
) {
  const result = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    let d = Infinity;
    for (let i = y * width; i < (y + 1) * width; i++) {
      d = selected(i) ? 0 : d + 1;
      result[i] = d * d;
    }
    d = Infinity;
    for (let i = (y + 1) * width - 1; i >= y * width; i--) {
      d = result[i] === 0 ? 0 : d + 1;
      result[i] = Math.min(result[i]!, d * d);
    }
  }
  const rows = new Int32Array(height),
    starts = new Float64Array(height),
    costs = new Float64Array(height);
  for (let x = 0; x < width; x++) {
    let last = -1;
    for (let y = 0; y < height; y++) {
      const cost = result[y * width + x]!;
      if (!Number.isFinite(cost)) continue;
      let start = -Infinity;
      while (last >= 0) {
        const row = rows[last]!;
        start = (cost - costs[last]! + y * y - row * row) / (2 * (y - row));
        if (start > starts[last]!) break;
        last--;
      }
      last++;
      rows[last] = y;
      starts[last] = start;
      costs[last] = cost;
    }
    if (last < 0) continue;
    let k = 0;
    for (let y = 0; y < height; y++) {
      while (k < last && starts[k + 1]! <= y) k++;
      result[y * width + x] = costs[k]! + (y - rows[k]!) ** 2;
    }
  }
  return result;
}
