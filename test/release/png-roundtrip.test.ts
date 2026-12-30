import assert from "node:assert/strict";
import { test } from "node:test";
import { sheetOf } from "../fixtures/synthetic.ts";
import { createRaster, decodePng, encodePng } from "../../src/image/raster.ts";

const sparse = createRaster(128, 128);
for (let i = 0; i < 128 * 128; i += 97) sparse.data.fill(i % 256, i * 4, i * 4 + 4);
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
for (const [kind, raster] of Object.entries({ flat, painted, atlas: sheetOf(), sparse })) {
  test(`shipped PNG pixels and bytes for ${kind} pixels`, () => {
    const bytes = encodePng(raster);
    assert.deepEqual(decodePng(bytes), raster);
    assert.deepEqual(encodePng(raster), bytes);
  });
}
