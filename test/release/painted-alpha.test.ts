import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, getPixel, setPixel } from "../../src/image/raster.ts";
import { matteFigure } from "../../src/sheet/matte.ts";
import { wholeImageFigure } from "../../src/sheet/slice.ts";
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
