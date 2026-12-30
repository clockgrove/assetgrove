// Run with node scripts/bench-png.ts from the repository root.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { constants } from "node:zlib";
import { PNG } from "pngjs";
import { createRaster, decodePng, encodePng, type Raster } from "../src/image/raster.ts";

// Shipped encoder at 70072ae6, including the input and output copies.
function before(r: Raster): Uint8Array {
  const png = new PNG({ width: r.width, height: r.height, colorType: 6, inputColorType: 6 });
  png.data.set(r.data);
  const compressed = PNG.sync.write(png, {
    deflateLevel: 9,
    deflateStrategy: constants.Z_DEFAULT_STRATEGY,
  });
  const reference = PNG.sync.write(png);
  return new Uint8Array(compressed.length <= 1.25 * reference.length ? compressed : reference);
}

function measure(encode: typeof encodePng, raster: Raster) {
  const start = performance.now();
  const bytes = encode(raster);
  return { ms: performance.now() - start, size: bytes.length };
}

const sparse = createRaster(1024, 1024);
for (let i = 0; i < sparse.width * sparse.height; i += 97)
  sparse.data.fill(i % 256, i * 4, i * 4 + 4);
const pictures = {
  photo: decodePng(readFileSync("docs/img/nugget-video-to-3d.png")),
  normal: decodePng(
    readFileSync(
      "docs/examples/sample-set/assets/source/robot/robot_NormalGL_5f39e0cb-e5f6-40f4-aec5-541ec1fd8642.png",
    ),
  ),
  sparse,
};

let halved = false;
for (const [name, raster] of Object.entries(pictures)) {
  before(raster);
  const bytes = encodePng(raster);
  assert.deepEqual(decodePng(bytes), raster);
  const old = [];
  const current = [];
  for (let i = 0; i < 3; i++) {
    old.push(measure(before, raster));
    current.push(measure(encodePng, raster));
  }
  const median = (runs: ReturnType<typeof measure>[]) => runs.sort((a, b) => a.ms - b.ms)[1]!;
  const baseline = median(old);
  const result = median(current);
  console.log(name, raster.width, raster.height, { baseline, result });
  assert.ok(result.size <= baseline.size * 1.05);
  if (raster === sparse) assert.ok(result.size >= baseline.size * 0.95);
  if (raster.width * raster.height >= 1_000_000 && result.ms <= baseline.ms / 2) halved = true;
}
assert.ok(halved, "No megapixel picture encoded in half the time");
