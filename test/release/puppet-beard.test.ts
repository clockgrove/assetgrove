import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, getPixel, setPixel } from "../../src/image/raster.ts";
import { finish } from "../../src/puppet/cut.ts";

test("speech drops detached beard tips shifted two pixels but keeps attached jaw paint", () => {
  const head = createRaster(40, 60),
    blank = createRaster(40, 60);
  const ink = [80, 60, 40, 255] as const;
  for (let y = 10; y <= 30; y++) for (let x = 10; x <= 25; x++) setPixel(head, x, y, ink);
  for (const x of [14, 22]) setPixel(head, x, 31, ink);
  setPixel(head, 30, 28, ink);
  for (let x = 26; x <= 36; x++) setPixel(head, x, 30, ink);
  const open = structuredClone(head);
  for (let x = 26; x <= 36; x++) setPixel(open, x, 30, [0, 0, 0, 0]);
  for (let x = 26; x <= 36; x++) setPixel(open, x, 34, ink);
  for (const x of [14, 22]) {
    setPixel(open, x, 31, [0, 0, 0, 0]);
    setPixel(open, x, 33, ink);
  }
  setPixel(open, 18, 31, ink);
  const fixed = finish(
    head,
    { head, open, body: blank, arm: blank, thigh: blank },
    { x: 10, y: 26, width: 22, height: 10 },
    false,
  );
  for (const x of [14, 22]) assert.equal(getPixel(fixed.open, x, 33)[3], 0);
  assert.equal(getPixel(fixed.open, 18, 31)[3], 255);
  assert.equal(getPixel(fixed.open, 30, 28)[3], 255);
  assert.equal(getPixel(fixed.open, 35, 30)[3], 0);
});
