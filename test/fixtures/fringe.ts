import { createRaster } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import type { Rgb } from "../../src/types.ts";

/**
 * An opaque still as a model draws it, for the stage and planned paths, whose own matte runs on it: dark fur on a pale backdrop, its upper edge rimmed 3 px deep in a
 * shade of the backdrop. The rim is further than stage's background tolerance from the backdrop,
 * so the stage matte keeps it as subject: a fringe of the backdrop the fur does not have. Without
 * the rim (`withRim` false), the same fur on the same backdrop.
 */
export function fringedStill(size: number, withRim = true): Raster {
  const backdrop: Rgb = [245, 243, 238];
  const fur: Rgb = [72, 54, 42];
  const rim: Rgb = [214, 210, 203];
  const cx = size / 2;
  const cy = size * 0.55;
  const radius = size * 0.3;
  const r = createRaster(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const c = d < radius - (withRim && y < cy ? 3 : 0) ? fur : d < radius ? rim : backdrop;
      r.data.set([...c, 255], (y * size + x) * 4);
    }
  }
  return r;
}
