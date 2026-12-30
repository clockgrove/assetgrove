import assert from "node:assert/strict";
import { test } from "node:test";
import { PNG } from "pngjs";
import { sheetOf } from "../fixtures/synthetic.ts";
import { createRaster, decodePng, encodePng } from "../../src/image/raster.ts";

const sparse = createRaster(128, 128);
for (let i = 0; i < 128 * 128; i += 97) sparse.data.fill(i % 256, i * 4, i * 4 + 4);
const clustered = createRaster(128, 128);
clustered.data.fill(255, 0, clustered.data.length / 8);
const flat = createRaster(512, 512);
const painted = createRaster(512, 512);
let seed = 42;
for (let i = 0; i < painted.data.length; i += 4) {
  flat.data.set([80, 40, 10, 255], i);
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const diagonal = ((i / 4) % 512) + Math.floor(i / (4 * 512));
  const tint = (diagonal >> 3) + (seed >>> 28);
  painted.data.set([80 + tint, 40 + tint, 10 + tint, 255], i);
}
for (const [kind, raster] of Object.entries({
  flat,
  painted,
  atlas: sheetOf(),
  sparse,
  clustered,
})) {
  test(`shipped PNG size, pixels and bytes for ${kind} pixels`, () => {
    const png = new PNG({ width: raster.width, height: raster.height });
    png.data.set(raster.data);
    const reference = PNG.sync.write(png);
    const bytes = encodePng(raster);
    assert.ok(bytes.length <= reference.length * 1.25, `${bytes.length} vs ${reference.length}`);
    if (raster === sparse || raster === clustered) {
      const level9 = PNG.sync.write(png, { deflateLevel: 9, deflateStrategy: 0 });
      const original = level9.length <= 1.25 * reference.length ? level9 : reference;
      assert.deepEqual(Buffer.from(bytes), original);
    }
    assert.deepEqual(decodePng(bytes), raster);
    assert.deepEqual(encodePng(raster), bytes);
  });
}

test("regularly spaced dots retain the original dictionary compression", () => {
  const raster = createRaster(256, 256);
  for (let i = 0; i < 256 * 256; i += 12) raster.data.fill(i % 256, i * 4, i * 4 + 4);
  const png = new PNG({ width: 256, height: 256 });
  png.data.set(raster.data);
  const original = PNG.sync.write(png, { deflateLevel: 9, deflateStrategy: 0 });
  assert.equal(encodePng(raster).length, original.length);
});
