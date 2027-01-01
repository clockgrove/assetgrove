import assert from "node:assert/strict";
import { test } from "node:test";
import { InputError } from "../../src/errors.ts";
import { createRaster, getPixel, setPixel } from "../../src/image/raster.ts";
import { cut } from "../../src/puppet/stage.ts";
import { resolveStyle } from "../../src/style.ts";

function coatSheet(end: number) {
  const sheet = createRaster(400, 200);
  for (let y = 0; y < 200; y++)
    for (let x = 0; x < 400; x++) {
      const coat = x >= 220 && x < 280 && y >= 10 && y < end;
      const other =
        x % 100 >= 45 && x % 100 < 55 && y % 100 >= 25 && y % 100 < 75 && !(x >= 300 && y >= 100);
      setPixel(
        sheet,
        x,
        y,
        coat ? [180, 60, 30, 255] : other ? [50, 40, 90, 255] : [0, 255, 0, 255],
      );
    }
  return sheet;
}

test("a coat extending 15% into the shin cell keeps its full hem", () => {
  const { body, shin } = cut(coatSheet(115), resolveStyle(undefined), false);
  assert.equal(body.height, 105);
  assert.deepEqual(getPixel(body, 59, 104), [180, 60, 30, 255]);
  assert.equal(shin.height, 50);
});

test("a coat touching the shin names both inseparable pieces", () => {
  assert.throws(
    () => cut(coatSheet(125), resolveStyle(undefined), false),
    (error: unknown) =>
      error instanceof InputError &&
      ["body", "shin"].every((key) => error.message.split(" ").includes(key)),
  );
});
