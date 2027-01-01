import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, getPixel, setPixel } from "../../src/image/raster.ts";

import { lift } from "../../src/puppet/cut.ts";
import { resolveStyle } from "../../src/style.ts";
function group() {
  const image = createRaster(150, 100);
  for (let y = 0; y < 100; y++)
    for (let x = 0; x < 150; x++) {
      const head = x >= 44 && x < 84 && y >= 44 && y < 84;
      const other =
        (y >= 87 && y < 98 && ((x >= 30 && x < 40) || (x >= 70 && x < 80))) ||
        (x >= 4 && x < 20 && y >= 40 && y < 60);
      setPixel(image, x, y, head || other ? [120, 60, 20, 255] : [0, 255, 0, 255]);
    }
  return image;
}
function cut(image: ReturnType<typeof group>) {
  const rest = createRaster(150, 100);
  setPixel(rest, 1, 1, [30, 40, 50, 255]);
  return lift(rest, { body: rest, group: image, open: rest }, resolveStyle(undefined), true);
}

test("single-pixel hairs retain coat colour to their tips in the standing layers", () => {
  const sheet = group();
  const coat = getPixel(sheet, 64, 64);
  const hairs = [];
  for (const y of [...Array.from({ length: 14 }, (_, i) => 46 + i), 62, 66, 72, 78]) {
    for (let x = 84; x < 104; x++) {
      const a = y < 60 ? (y % 2 ? 0.25 : 0.5) : y === 62 ? 0.5 : Math.max(0, (96 - x) / 24);
      if (!a) continue;
      setPixel(sheet, x, y, [
        Math.round(120 * a),
        Math.round(255 - 195 * a),
        Math.round(20 * a),
        255,
      ]);
      hairs.push({ x, y, a });
    }
  }
  const parts = cut(sheet);
  for (const image of Object.values(parts)) {
    for (let i = 0; i < image.data.length; i += 4) {
      if (image.data[i + 3])
        assert.ok(image.data[i + 1]! - Math.max(image.data[i]!, image.data[i + 2]!) <= 24);
    }
  }
  for (const { x, y, a } of hairs) {
    const [, green, , alpha] = getPixel(parts.head, x, y);
    assert.ok(Math.abs(alpha - 255 * a) < 3);
    assert.ok(Math.abs(green - coat[1]) <= 24);
  }
});

test("contrasting thin whiskers keep their own colour and opacity", () => {
  const sheet = group();
  for (const [y, v] of [
    [50, 20],
    [70, 250],
  ] as const)
    for (let x = 84; x < 104; x++) setPixel(sheet, x, y, [v, v, v, 255]);
  const { head } = cut(sheet);
  for (const [y, v] of [
    [50, 20],
    [70, 250],
  ] as const)
    for (let x = 84; x < 104; x++) assert.deepEqual(getPixel(head, x, y), [v, v, v, 255]);
});

test("a red strand carries its solid colour into a partially covered tip", () => {
  const sheet = group();
  for (let y = 44; y < 84; y++)
    for (let x = 44; x < 84; x++) setPixel(sheet, x, y, [200, 40, 40, 255]);
  for (let x = 84; x < 88; x++) setPixel(sheet, x, 62, [140, 105, 28, 255]);
  const pixel = getPixel(cut(sheet).head, 87, 62);
  assert.ok(
    pixel.every((v, i) => Math.abs(v - [200, 40, 40, 178][i]!) <= 3),
    String(pixel),
  );
});

test("flat leather beside red stays solid in a lifted head", () => {
  const sheet = group();
  for (let y = 44; y < 84; y++)
    for (let x = 44; x < 84; x++)
      setPixel(sheet, x, y, y < 64 ? [200, 40, 40, 255] : [150, 94, 30, 255]);
  const { head } = cut(sheet);
  for (let x = 44; x < 48; x++) assert.deepEqual(getPixel(head, x, 64), [150, 94, 30, 255]);
});
