import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLayers } from "../../src/image/layers.ts";
import { createRaster, getPixel, type Raster, setPixel } from "../../src/image/raster.ts";

function paint(
  image: Raster,
  x: number,
  y: number,
  width: number,
  height: number,
  colour: number[],
) {
  for (let v = y; v < y + height; v++)
    for (let u = x; u < x + width; u++) setPixel(image, u, v, [...colour, 255]);
}

function scene(offset = 0) {
  const background = createRaster(200, 160);
  paint(background, 0, 0, 200, 160, [200, 200, 200]);
  const approved = structuredClone(background);
  const keyed = createRaster(200, 160);
  paint(keyed, 0, 0, 200, 160, [0, 255, 0]);
  for (const image of [approved, keyed]) {
    const x = image === approved ? 40 : 40 + offset;
    paint(image, x, 25, 100, 100, [160, 160, 160]);
    paint(image, x + 10, 35, 20, 20, [200, 200, 200]);
    paint(image, 0, 0, 16, 24, [70, 30, 50]);
  }
  paint(approved, 130, 125, 36, 9, [100, 100, 100]);
  const run = () =>
    buildLayers(approved, background, keyed, "#00ff00", [
      { name: "flag", x: 0, y: 0, width: 20, height: 30, grounded: false },
      { name: "well", x: 30, y: 15, width: 120, height: 115, grounded: true },
    ]);
  return { run, approved, background, keyed };
}

test("layers preserve placement, clipped edges, interior colours and optional soft shadows", () => {
  const { pieces, rebuilt, faults } = scene().run();
  assert.deepEqual(faults, []);
  assert.deepEqual([rebuilt.width, rebuilt.height], [200, 160]);
  assert.equal(pieces.length, 2);
  const [flag, well] = pieces;
  assert.equal(flag!.shadow, undefined);
  assert.deepEqual(getPixel(rebuilt, 0, 0), [70, 30, 50, 255]);
  const { image, shadow, ...placement } = well!;
  assert.deepEqual(placement, {
    x: 40,
    y: 25,
    width: 100,
    height: 100,
    groundY: 125,
    depth: 1,
    name: "well",
  });
  assert.deepEqual(getPixel(image, 15, 15), [200, 200, 200, 255]);
  assert.ok(shadow);
  assert.deepEqual(getPixel(shadow.image, 140 - shadow.x, 130 - shadow.y), [0, 0, 0, 128]);
  assert.equal(getPixel(rebuilt, 140, 130)[0], 100);
});

test("alignment rejects two pixels even below the difference threshold", () => {
  for (const offset of [0, 1, 2, 3]) {
    const { metrics, faults } = scene(offset).run();
    assert.equal(metrics.pieces[1]!.shift, offset);
    assert.ok(metrics.pieces[1]!.difference < 0.03);
    assert.equal(faults.length > 0, offset > 1);
  }
});

test("a repainted piece fails independently of the full scene", () => {
  const { keyed, run } = scene();
  paint(keyed, 0, 0, 16, 24, [10, 10, 10]);
  const { metrics, faults } = run();
  assert.ok(metrics.pieces[0]!.difference > 0.03);
  assert.ok(metrics.rebuilt < 0.015);
  assert.equal(faults.length, 1);
});

test("background changes outside pieces fail below the whole-picture limit", () => {
  const { background, run } = scene();
  paint(background, 160, 10, 16, 16, [40, 40, 40]);
  const { metrics, faults } = run();
  assert.ok(metrics.background > 0.005);
  assert.ok(metrics.rebuilt < 0.015);
  assert.equal(faults.length, 1);
});

test("the shadow-on reconstruction has its own full-frame limit", () => {
  const { keyed, run } = scene();
  paint(keyed, 90, 70, 25, 25, [0, 0, 0]);
  const { metrics, faults } = run();
  assert.ok(metrics.rebuilt > 0.015);
  assert.equal(metrics.background, 0);
  assert.equal(faults.length, 2);
});

test("an unchanged plate cannot pass by hiding the original under the cutout", () => {
  const { run, background, approved } = scene();
  background.data.set(approved.data);
  assert.equal(run().faults.length, 2);
});
