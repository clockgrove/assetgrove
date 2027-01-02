import assert from "node:assert/strict";
import { test } from "node:test";
import { encodePng, getPixel } from "../../src/image/raster.ts";
import { lightingFill } from "./lighting-fill.ts";

test("a narrow shadow keeps a dark fill for the ink check", () => {
  for (const width of [1, 2]) {
    const { frame, check } = lightingFill(16, (x) =>
      x >= 4 && x < 4 + width ? [168, 84, 0] : [240, 120, 0],
    );
    assert.ok(check.convert(frame));
    assert.ok(check.compare(encodePng(frame)).passed);
    assert.deepEqual(getPixel(frame, 4, 8), [0, 0, 0, 255]);
  }
});
