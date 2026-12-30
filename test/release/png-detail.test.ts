import assert from "node:assert/strict";
import { test } from "node:test";
import { PNG } from "pngjs";
import { createRaster, encodePng, decodePngWithAlpha } from "../../src/image/raster.ts";

test("small variations on an opaque background stay within 5% of level 9", () => {
  const raster = createRaster(256, 256);
  let seed = 42;
  for (let i = 0; i < raster.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    raster.data.set(
      [100 + ((seed >>> 24) % 2), 100 + ((seed >>> 8) % 2), 100 + ((seed >>> 16) % 2), 255],
      i,
    );
  }
  const png = new PNG({ width: 256, height: 256 });
  png.data.set(raster.data);
  const original = PNG.sync.write(png, { deflateLevel: 9, deflateStrategy: 0 });
  const bytes = encodePng(raster);
  assert.ok(bytes.length <= original.length * 1.05, `${bytes.length} vs ${original.length}`);
  assert.deepEqual(decodePngWithAlpha(bytes), { raster, alpha: true });
  assert.deepEqual(encodePng(raster), bytes);
});
