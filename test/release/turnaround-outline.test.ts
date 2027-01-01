import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { cut, picture } from "../fixtures/coat.ts";

test("attached outlines and limbs stay opaque against lower-excess paint", () => {
  for (const scale of [1, 2]) {
    const { image, failed } = cut(
      picture(scale, "#00ff00", (x, y) => {
        if (y >= 500 * scale) return x < 3 ? [200, 200, 200] : undefined;
        if (x < (y < 400 ? 2 : 6)) return [30, 30, 30];
        return y < 200 ? [200, 30, 30] : [153, 80, 45];
      }),
      "#00ff00",
    );
    assert.deepEqual(failed, []);
    for (const y of [100, 300, 450, 550 * scale])
      for (let x = 0; x < (y < 400 ? 2 : y === 450 ? 6 : 3); x++)
        assert.deepEqual(
          getPixel(image, 4 + x, 4 + y),
          y === 550 * scale ? [200, 200, 200, 255] : [30, 30, 30, 255],
        );
  }
});
