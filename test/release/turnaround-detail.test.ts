import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { cut, picture } from "../fixtures/coat.ts";

test("olive collar, two-pixel outline, limb and whisker keep their solid paint", () => {
  const { failed, image } = cut(
    picture(1, "#00ff00", (x, y) => {
      if (y >= 500) return x < 2 ? [90, 50, 30] : undefined;
      if (x >= 800) return y < 2 ? [255, 255, 255] : undefined;
      return x < 2 ? [28, 31, 29] : y < 14 ? [110, 140, 60] : [255, 241, 212];
    }),
    "#00ff00",
    ["#6e8c3c"],
  );
  assert.deepEqual(failed, []);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(getPixel(image, 4 + i, 204), [28, 31, 29, 255]);
    assert.deepEqual(getPixel(image, 4 + i, 580), [90, 50, 30, 255]);
    assert.deepEqual(getPixel(image, 860, 4 + i), [255, 255, 255, 255]);
    assert.deepEqual(getPixel(image, 304, 4 + i), [110, 140, 60, 255]);
  }
});
