import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, getPixel, setPixel, opaqueBox } from "../../src/image/raster.ts";
import { frame, finish, lift } from "../../src/puppet/cut.ts";
import { resolveStyle } from "../../src/style.ts";

function paint() {
  const image = createRaster(40, 60);
  for (let y = 10; y < 50; y++)
    for (let x = 10; x < 30; x++) setPixel(image, x, y, [80, 120, 180, 255]);
  return image;
}
const style = resolveStyle(undefined);
test("full frame replies scale together and keep the coat hem", () => {
  const side = createRaster(80, 120);
  const group = paint();
  for (let x = 10; x < 30; x++) setPixel(group, x, 30, [255, 0, 255, 0]);
  const { body, head, thigh } = lift(
    side,
    { body: paint(), group, arm: paint(), open: paint() },
    style,
    false,
  );
  assert.deepEqual(getPixel(body, 58, 98), [80, 120, 180, 255]);
  assert.deepEqual(getPixel(head, 40, 40), [80, 120, 180, 255]);
  assert.deepEqual(getPixel(thigh, 40, 70), [80, 120, 180, 255]);
  assert.equal(getPixel(head, 40, 70)[3], 0);
});
test("inseparable head and leg or an altered aspect ratio name the failed edit", () => {
  for (const [group, name, part] of [
    [paint(), "shape", "head or leg"],
    [createRaster(41, 60), "ratio", "group"],
  ] as const)
    assert.throws(() => lift(paint(), { group }, style, false), { fault: { name, part } });
});
test("a 20-level cast is corrected on visible pixels and only the jaw changes in speech", () => {
  const side = paint(),
    head = paint(),
    open = paint();
  for (let y = 10; y < 50; y++)
    for (let x = 10; x < 30; x++) {
      setPixel(head, x, y, [100, 140, 200, 255]);
      setPixel(open, x, y, [82, 122, 182, 255]);
    }
  setPixel(open, 27, 40, [0, 0, 0, 255]);
  const blank = createRaster(40, 60);
  const fixed = finish(
    side,
    { body: blank, arm: blank, thigh: blank, head, open },
    { x: 25, y: 38, width: 4, height: 6 },
    false,
  );
  assert.deepEqual(fixed.head, side);
  assert.deepEqual(getPixel(fixed.open, 27, 40), [0, 0, 0, 255]);
  for (let y = 0; y < 60; y++)
    for (let x = 0; x < 40; x++)
      if (y < 38 || y >= 44 || x < 25 || x >= 29)
        assert.deepEqual(getPixel(fixed.open, x, y), getPixel(side, x, y));
});
test("left-facing small art is reflected in a padded proportional frame", () => {
  const image = paint();
  setPixel(image, 10, 10, [255, 0, 0, 255]);
  for (let y = 10; y < 12; y++)
    for (let x = 10; x < 12; x++) setPixel(image, x, y, [255, 0, 0, 255]);
  const side = frame(image, true);
  assert.equal(side.width, 1024);
  assert.equal(side.height, 1536);
  const b = opaqueBox(side, undefined, 128)!;
  assert.ok(Math.abs(2 * b.width - b.height) <= 2);
  assert.deepEqual(getPixel(side, b.x + b.width - 20, b.y + 20), [255, 0, 0, 255]);
});
