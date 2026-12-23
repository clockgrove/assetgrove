import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeImage, createRaster } from "../../src/image/raster.ts";
import { layoutDrift, MAX_LAYOUT_DRIFT } from "../../src/image/weather.ts";

test("layout cutoff separates cool rainy scenes from their translated counterparts", () => {
  let worst = 0,
    closest = Infinity;
  for (const name of [
    "fence-panel-a-scene",
    "fox-b-scene",
    "garage-b-scene",
    "kitchen",
    "lawn",
    "shop-sign",
  ]) {
    const source = decodeImage(
      readFileSync(new URL("../fixtures/turnaround-subject/" + name + ".png", import.meta.url)),
    );
    const { width, height } = source;
    for (const shift of [0, Math.round(width / 16)]) {
      const image = createRaster(width, height);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const p = (y * width + x) * 4;
          const q = (y * width + Math.max(0, x - shift)) * 4;
          const rain = (x + Math.floor(y / 3)) % 23 === 0 ? 48 : 0;
          for (let c = 0; c < 3; c++)
            image.data[p + c] = Math.round(source.data[q + c]! * (0.35 + 0.06 * c)) + rain;
          image.data[p + 3] = source.data[q + 3]!;
        }
      const score = layoutDrift(source, image);
      if (shift) closest = Math.min(closest, score);
      else worst = Math.max(worst, score);
    }
  }
  assert.ok(worst < MAX_LAYOUT_DRIFT && closest > MAX_LAYOUT_DRIFT);
  assert.ok(Math.abs(MAX_LAYOUT_DRIFT - (worst + closest) / 2) < 1e-9);
});
