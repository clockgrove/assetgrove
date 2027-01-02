import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { lightingInks } from "../../src/relight-inks.ts";

export const inks = ["#000000", "#f07800", "#322850", "#f0f0f0"];

export function lightingFill(
  size: number,
  tint: (x: number, y: number) => number[],
  grain = false,
  base: number[] = [240, 120, 0],
) {
  const flat = createRaster(size, size);
  const frame = createRaster(size, size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      setPixel(flat, x, y, grain && !x ? [210, 240, 240, 255] : [...base, 255]);
      setPixel(frame, x, y, [...tint(x, y), 255]);
    }
  return { frame, check: lightingInks(encodePng(flat), inks) };
}

export function grain(sigma: number) {
  let seed = 1;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) + 1) / 2 ** 32;
  return (value: number) =>
    Math.min(
      255,
      Math.max(
        0,
        Math.round(
          value + sigma * Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random()),
        ),
      ),
    );
}
