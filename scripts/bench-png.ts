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
const disc = createRaster(1024, 1024);
let seed = 42;
for (let y = 0; y < 1024; y++) {
  for (let x = 0; x < 1024; x++) {
    if ((x - 512) ** 2 + (y - 512) ** 2 >= 180 ** 2) continue;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    disc.data.set([seed >>> 24, seed >>> 16, seed >>> 8, 255], (y * 1024 + x) * 4);
  }
}
const noise = createRaster(1024, 1024);
for (let i = 0; i < noise.data.length; i += 4) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  noise.data.set([seed >>> 24, seed >>> 16, seed >>> 8, 255], i);
}
const pictures = {
  noise,
  sprite: decodePng(readFileSync("bench/best-vs-best/sprite/anchors/nb3-2.made.png")),
  key: decodePng(readFileSync("bench/best-vs-best/sprite/default-brass-key.made.png")),
  fox: decodePng(readFileSync("bench/nb3-lookdev-turnaround/lookdev/fox-2-default.png")),
  chick: decodePng(readFileSync("bench/best-vs-best/edit/sources/default-yellow-chick.png")),
  photo: decodePng(readFileSync("docs/img/nugget-video-to-3d.png")),
  normal: decodePng(
    readFileSync(
      "docs/examples/sample-set/assets/source/robot/robot_NormalGL_5f39e0cb-e5f6-40f4-aec5-541ec1fd8642.png",
    ),
  ),
  sparse,
  disc,
};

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
  if (raster === sparse || raster === disc) assert.ok(result.size >= baseline.size * 0.95);
  if (raster.width * raster.height >= 1_000_000) assert.ok(result.ms <= baseline.ms / 2, name);
}
