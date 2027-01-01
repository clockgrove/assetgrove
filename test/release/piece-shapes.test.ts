import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, getPixel, setPixel } from "../../src/image/raster.ts";
import { pieceShapes } from "../../src/sheet/piece-shapes.ts";
import { resolveStyle } from "../../src/style.ts";

const style = resolveStyle(undefined);
const grid = { columns: 2, rows: 1 };
const paint = [40, 80, 120, 255];

test("a detached shape crossing a cell boundary stays entirely with its majority", () => {
  const sheet = createRaster(41, 20);
  setPixel(sheet, 8, 8, paint);
  setPixel(sheet, 30, 8, paint);
  for (let x = 18; x <= 22; x++) setPixel(sheet, x, 4, paint);
  const [left, right] = pieceShapes(sheet, true, grid, style);
  assert.deepEqual(left!.sides, []);
  assert.deepEqual(right!.sides, []);
  assert.equal(getPixel(left!.image, 18, 4)[3], 0);
  assert.equal(right!.x, -2);
  assert.deepEqual(getPixel(right!.image, 0, 4), paint);
  assert.deepEqual(getPixel(right!.image, 12, 8), paint);
});

test("a joined pair is refused on both sides of the shared boundary", () => {
  const sheet = createRaster(20, 40);
  sheet.data.fill(255);
  for (let y = 8; y <= 32; y++) for (let x = 6; x <= 13; x++) setPixel(sheet, x, y, paint);
  const cuts = pieceShapes(sheet, false, { columns: 1, rows: 2 }, style);
  assert.deepEqual(
    cuts.map((cut) => cut?.sides),
    [["bottom"], ["top"]],
  );
});

test("contact with the sheet edge follows the whole shape to its owner", () => {
  const sheet = createRaster(40, 20);
  for (let x = 16; x <= 21; x++) setPixel(sheet, x, 0, paint);
  const [left, right] = pieceShapes(sheet, true, grid, style);
  assert.deepEqual(left!.sides, ["top"]);
  assert.equal(right, undefined);
});
