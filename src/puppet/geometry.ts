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
