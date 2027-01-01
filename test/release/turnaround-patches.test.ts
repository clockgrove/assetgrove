import assert from "node:assert/strict";
import { test } from "node:test";
import { cut, picture } from "../fixtures/coat.ts";

test("the cell scales the flat ground overlap limit", () => {
  for (const scale of [0.5, 1, 2])
    for (const width of [4, 12]) {
      // The greenish body needs an interior sample even at a squared depth of 256.
      const image = picture(scale, "#00ff00", (x, y) =>
        x < width * scale && y >= 100 * scale && y < (100 + width) * scale
          ? [40, 220, 40]
          : [100, 135, 100],
      );
      assert.deepEqual(cut(image, "#00ff00").failed, width === 4 ? [] : ["front:ground-overlap"]);
    }
});
