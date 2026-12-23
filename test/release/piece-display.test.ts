import assert from "node:assert/strict";
import { test } from "node:test";
import { InputError } from "../../src/errors.ts";
import { createRaster, setPixel } from "../../src/image/raster.ts";
import { validateProfile } from "../../src/profile.ts";
import { checkGround } from "../../src/sheet/piece-display.ts";
import { sampleProfile } from "../../src/testing/samples.ts";

const ground = { name: "wet soil", color: "#000000" };

test("pieceDisplay validates size and distinct named RGB grounds", () => {
  const parse = (minEdge: number, grounds: (typeof ground)[]) =>
    validateProfile({ ...sampleProfile(), pieceDisplay: { minEdge, grounds } }, "profile")
      .pieceDisplay;
  for (const n of [1, 2, 63, 64])
    assert.deepEqual(parse(n, [ground]), { minEdge: n, grounds: [ground] });
  for (const n of [0, 1.5, 65]) assert.throws(() => parse(n, [ground]), InputError);
  const many = Array.from({ length: 9 }, (_, i) => ({ ...ground, name: String(i) }));
  for (const n of [7, 8]) assert.equal(parse(16, many.slice(0, n))?.grounds.length, n);
  for (const invalid of [
    [],
    many,
    [ground, ground],
    [{ ...ground, color: "#123" }],
    [{ ...ground, name: "" }],
  ])
    assert.throws(() => parse(16, invalid), InputError);
});

function mark(id: string, level = 255, shift = 0, hole = 0, width = 4) {
  const pixels = createRaster(8, 8);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < width; x++)
      if (x >= hole || y >= hole) setPixel(pixels, x + 2 + shift, y, [level, level, level, 255]);
  return { id, pixels };
}

test("ground thresholds include 24 levels and account for alpha", () => {
  for (const n of [23, 24, 25]) {
    const light = mark("light");
    const dim = mark("dim", 255 - n);
    const ghost = mark("ghost");
    for (let i = 3; i < ghost.pixels.data.length; i += 4)
      if (ghost.pixels.data[i]) ghost.pixels.data[i] = n;
    const { report } = checkGround([light, dim, ghost], ground);
    assert.deepEqual(report.pairs, n <= 24 ? [["light", "dim"]] : []);
    assert.deepEqual(report.faint, n <= 24 ? ["ghost"] : []);
  }
});

test("labelledPairs measures missed lookalikes and false alarms", () => {
  // Same symbol under rendering variation versus deliberately different game tokens.
  const lookalikes = [
    mark("copy"),
    mark("shade", 240),
    mark("chip", 255, 0, 1),
    mark("jitter", 255, 1),
  ];
  const badge = mark("badge");
  for (const x of [3, 4])
    for (const y of [3, 4]) setPixel(badge.pixels, x, y, [100, 100, 100, 255]);
  const distinct = [
    mark("grey", 128),
    mark("thin", 255, 0, 0, 2),
    mark("corner", 255, 0, 2),
    badge,
  ];
  const flagged = (piece: ReturnType<typeof mark>) =>
    checkGround([mark("bar"), piece], ground).report.pairs.length === 1;
  assert.deepEqual(lookalikes.map(flagged), [true, true, true, false]);
  assert.deepEqual(distinct.map(flagged), [false, false, false, true]);
});
