import assert from "node:assert/strict";
import { test } from "node:test";
import { encodePng, createRaster, getPixel, setPixel, opaqueBox } from "../../src/image/raster.ts";
import {
  splitGroup,
  correctedPaint,
  frame,
  finish,
  lift,
  isolated,
  liftKey,
} from "../../src/puppet/cut.ts";
import { resolveStyle } from "../../src/style.ts";

function paint() {
  const image = createRaster(40, 60);
  for (let y = 10; y < 50; y++)
    for (let x = 10; x < 30; x++) setPixel(image, x, y, [80, 120, 180, 255]);
  return image;
}
const style = resolveStyle(undefined);
test("correction accepts 80 percent overlap and mean channel difference through ten", () => {
  const before = paint();
  for (const [offset, delta, used] of [
    [3, 29, true],
    [4, 30, true],
    [4, 31, false],
    [5, 29, false],
  ] as const) {
    const edit = createRaster(40, 60);
    for (let y = 10; y < 50; y++)
      for (let x = 10 + offset; x < 30 + offset; x++)
        setPixel(edit, x, y, [80 + delta, 120, 180, 255]);
    assert.equal(
      !!correctedPaint(encodePng(edit), before, style, false, "arm", liftKey(before)),
      used,
    );
  }
});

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
    [createRaster(42, 60), "ratio", "group"],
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
      setPixel(open, x, y, [100, 140, 200, 255]);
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
  assert.deepEqual(getPixel(fixed.open, 26, 40), getPixel(side, 26, 40));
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

test("rounded landscape edits keep centred paint in the common frame", () => {
  const side = createRaster(1536, 1024);
  const edit = createRaster(1264, 848);
  for (const y of [210, 634])
    for (let dy = -8; dy <= 8; dy++)
      for (let x = 624; x <= 640; x++) setPixel(edit, x, y + dy, [100, 90, 80, 255]);
  const parts = lift(side, { group: edit, body: edit, arm: edit, open: edit }, style, false);
  for (const image of [parts.head, parts.body, parts.thigh]) {
    assert.equal(image.width, 1536);
    assert.equal(image.height, 1024);
    assert.equal(getPixel(image, 768, image === parts.thigh ? 766 : 254)[3], 255);
  }
});

test("transparent edits settle empty space and solid paint before separating islands", () => {
  const group = paint();
  for (let i = 3; i < group.data.length; i += 4) group.data[i] = group.data[i] ? 252 : 2;
  for (let x = 10; x < 30; x++) setPixel(group, x, 30, [100, 100, 100, 2]);
  const parts = lift(paint(), { group, body: group, arm: group, open: group }, style, false);
  assert.equal(getPixel(parts.thigh, 15, 40)[3], 255);
  assert.equal(getPixel(parts.body, 15, 30)[3], 0);
});

test("a noisy sleeve stays intact and the coat underneath loses its colour cast", () => {
  const arm = paint(),
    body = paint(),
    side = paint(),
    blank = createRaster(40, 60);
  for (let y = 10; y < 50; y++)
    for (let x = 10; x < 30; x++) {
      setPixel(body, x, y, [100, 140, 200, 255]);
      if (x < 20) {
        const noise = ((y % 5) - 2) * 3;
        setPixel(arm, x, y, [100 + noise, 140 - noise, 200 + noise, 255]);
      } else setPixel(arm, x, y, [0, 0, 0, 0]);
    }
  const parts = finish(
    side,
    { body, arm, open: paint(), head: blank, thigh: blank },
    { x: 0, y: 0, width: 0, height: 0 },
    false,
  );
  for (let y = 10; y < 50; y++)
    for (let x = 10; x < 20; x++) {
      const noise = ((y % 5) - 2) * 3;
      assert.deepEqual(getPixel(parts.arm, x, y), [80 + noise, 120 - noise, 180 + noise, 255]);
    }
  assert.deepEqual(parts.body, side);
});

test("transparent and flat edits lose key islands and spill without losing a green cap", () => {
  const side = paint();
  setPixel(side, 12, 12, [0, 255, 0, 255]);
  assert.notEqual(liftKey(side).colour, "#00FF00");
  assert.deepEqual(getPixel(isolated(side, side, style, false, "head"), 12, 12), [0, 255, 0, 255]);
  for (const flat of [true, false]) {
    const edit = paint();
    if (flat)
      for (let i = 0; i < edit.data.length; i += 4)
        if (!edit.data[i + 3]) edit.data.set([0, 255, 0, 255], i);
    for (let x = 12; x < 20; x++) setPixel(edit, x, 24, [0, 255, 0, 255]);
    setPixel(edit, 16, 37, [0, 255, 0, 255]);
    setPixel(edit, 10, 16, [40, 188, 90, 255]);
    const clean = isolated(edit, paint(), style, false, "body");
    for (let x = 12; x < 20; x++) assert.equal(getPixel(clean, x, 24)[3], 0);
    assert.equal(getPixel(clean, 16, 37)[3], 0);
    const [r, g, b, a] = getPixel(clean, 10, 16);
    assert.ok(g <= Math.max(r, b) + 1 && a > 0 && a < 255);
  }
});

test("a second standing leg larger than a person's head cannot replace it", () => {
  const group = createRaster(40, 60);
  for (const [left, top, right, bottom] of [
    [15, 5, 25, 15],
    [10, 25, 19, 55],
    [22, 30, 29, 53],
  ] as const)
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++) setPixel(group, x, y, [80, 120, 180, 255]);
  const { head, thigh } = splitGroup(paint(), group, style, false);
  assert.equal(opaqueBox(head!)?.y, 5);
  assert.equal(opaqueBox(thigh!)?.x, 10);
});
