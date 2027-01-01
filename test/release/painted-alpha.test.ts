import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, getPixel, setPixel } from "../../src/image/raster.ts";
import { matteFigure } from "../../src/sheet/matte.ts";
import { sliceSheet, wholeImageFigure } from "../../src/sheet/slice.ts";
import { resolveStyle } from "../../src/style.ts";
import { cutTurnaround } from "../../src/turnaround.ts";
import { sheetOf } from "../fixtures/synthetic.ts";

test("one stray clear pixel leaves all four painted cells on the colour matte", () => {
  const sheet = sheetOf();
  sheet.data[3] = 0;
  const cut = cutTurnaround(sheet, resolveStyle(undefined), { ground: "#f5f3ee" });
  assert.equal(cut.reasons.filter((r) => r.check.endsWith(":ground-colour") && r.passed).length, 4);
  assert.ok(cut.reasons.every((r) => r.passed));
});

test("source alpha keeps detached paint through the settle thresholds before styling", () => {
  const sheet = createRaster(128, 128);
  for (let y = 16; y < 48; y++)
    for (let x = 16; x < 48; x++)
      for (const dx of [0, 64])
        for (const dy of [0, 64]) setPixel(sheet, x + dx, y + dy, [90, 40, 20, 255]);
  for (const [x, a] of [5, 6, 127, 128, 249, 250].entries())
    setPixel(sheet, 24 + x, 5, [100, 20, 30, a]);
  const soft = resolveStyle({ alpha: { mode: "soft" } });
  const front = cutTurnaround(sheet, soft).views.front!;
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map((i) => getPixel(front, 12 + i, 4)[3]),
    [0, 6, 127, 128, 249, 255],
  );
  assert.deepEqual(getPixel(front, 13, 4), [100, 20, 30, 6]);
  const binary = resolveStyle({
    alpha: { mode: "binary", threshold: 128 },
    color: { rule: "palette", palette: ["#123456"] },
  });
  const styled = matteFigure(wholeImageFigure(sheet), binary).image;
  assert.deepEqual(getPixel(styled, 26, 5), [0, 0, 0, 0]);
  assert.deepEqual(getPixel(styled, 27, 5), [18, 52, 86, 255]);
});

test("a nearly clear speck at a cell's edge does not refuse a whole figure", () => {
  const sheet = createRaster(128, 128);
  for (let y = 16; y < 48; y++)
    for (let x = 16; x < 48; x++)
      for (const dx of [0, 64])
        for (const dy of [0, 64]) setPixel(sheet, x + dx, y + dy, [90, 40, 20, 255]);
  const failures = () =>
    cutTurnaround(sheet, resolveStyle({ alpha: { mode: "soft" } }))
      .reasons.filter((r) => !r.passed)
      .map((r) => r.reason);
  setPixel(sheet, 127, 120, [90, 40, 20, 9]);
  assert.deepEqual(failures(), []);
  for (let x = 112; x < 128; x++) setPixel(sheet, x, 90, [90, 40, 20, 255]);
  assert.deepEqual(failures(), ["the back figure touches its cell's edge (right)"]);
});

test("transparent sheet crops keep each tail and wisp once and exclude rejected marks", () => {
  const sheet = createRaster(192, 64);
  for (let x = 16; x < 48; x++)
    for (let y = 16; y < 48; y++)
      for (const dx of [0, 64, 128]) setPixel(sheet, x + dx, y, [20, 30, 40, 255]);
  for (let x = 48; x < 68; x++) setPixel(sheet, x, 32, [255, 0, 0, 255]);
  setPixel(sheet, 22, 2, [100, 0, 0, 120]);
  setPixel(sheet, 76, 32, [100, 0, 0, 90]);
  for (let x = 150; x < 154; x++)
    for (let y = 3; y < 8; y++) setPixel(sheet, x, y, [0, 255, 0, 255]);
  for (const components of [false, true]) {
    const result = sliceSheet(
      sheet,
      { count: 3, components, padding: 13, blobs: [{ id: "150,3,4x5", kind: "label" }] },
      true,
    );
    assert.equal(result.mode, components ? "components" : "grid");
    const images = result.figures.map(
      (f) => matteFigure(f, resolveStyle({ alpha: { mode: "soft" } })).image,
    );
    const alphas = (x: number, y: number) =>
      result.figures.map(({ box }, i) =>
        x < box.x || y < box.y || x >= box.x + box.width || y >= box.y + box.height
          ? 0
          : getPixel(images[i]!, x - box.x, y - box.y)[3],
      );
    assert.deepEqual(alphas(67, 32), [255, 0, 0]);
    assert.deepEqual(alphas(22, 2), [120, 0, 0]);
    assert.deepEqual(alphas(76, 32), [0, 90, 0]);
    assert.deepEqual(alphas(151, 4), [0, 0, 0]);
    assert.equal(
      result.figures[2]!.transforms.find((t) => t.op === "strip-labels")?.["removed"],
      1,
    );
  }
});

test("a connected strand stays with its pose past a closer neighbour and label", () => {
  const sheet = createRaster(192, 64);
  for (let y = 16; y < 48; y++) {
    for (let x = 20; x < 32; x++) setPixel(sheet, x, y, [20, 30, 40, 255]);
    for (let x = 68; x < 120; x++) setPixel(sheet, x, y, [20, 30, 40, 255]);
    for (let x = 144; x < 176; x++) setPixel(sheet, x, y, [20, 30, 40, 255]);
  }
  for (let x = 32; x < 62; x++) setPixel(sheet, x, 32, [100, 0, 0, 120 - (x - 32) * 3]);
  for (let x = 50; x < 54; x++)
    for (let y = 42; y < 47; y++) setPixel(sheet, x, y, [0, 255, 0, 255]);
  for (const components of [false, true]) {
    const result = sliceSheet(
      sheet,
      { count: 3, components, padding: 0, blobs: [{ id: "50,42,4x5", kind: "label" }] },
      true,
    );
    assert.equal(result.mode, components ? "components" : "grid");
    const [first, second] = result.figures;
    assert.equal(first!.box.x + first!.box.width, 62);
    assert.equal(second!.box.x, 68);
    const image = matteFigure(first!, resolveStyle({ alpha: { mode: "soft" } })).image;
    for (let x = 32; x < 62; x++)
      assert.deepEqual(
        getPixel(image, x - first!.box.x, 32 - first!.box.y),
        getPixel(sheet, x, 32),
      );
  }
});
