import assert from "node:assert/strict";
import { test } from "node:test";
import { PNG } from "pngjs";
import { sheetOf } from "../fixtures/synthetic.ts";
import { createRaster, decodePng, encodePng } from "../../src/image/raster.ts";

const flat = createRaster(512, 512);
flat.data.fill(255);
const painted = createRaster(512, 512);
let seed = 42;
const noise = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 28;
for (let i = 0; i < painted.data.length; i++)
  painted.data[i] = i % 4 === 3 ? 255 : 64 + (i >>> 13) + noise();
for (const [kind, raster] of Object.entries({ flat, painted, atlas: sheetOf() })) {
  test(`shipped PNG size, pixels and bytes for ${kind} pixels`, () => {
    const png = new PNG({ width: raster.width, height: raster.height });
    png.data.set(raster.data);
    const reference = PNG.sync.write(png);
    const bytes = encodePng(raster);
    assert.ok(bytes.length <= reference.length * 1.25, `${bytes.length} vs ${reference.length}`);
    assert.deepEqual(decodePng(bytes), raster);
    assert.deepEqual(encodePng(raster), bytes);
  });
}
