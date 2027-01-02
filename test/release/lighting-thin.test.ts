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

test("an edge pixel off the blend of two inks is no shaded area, a tinted block is", () => {
  const edge = lightingFill(16, (x) =>
    x < 8 ? [240, 120, 0] : x === 8 ? [90, 90, 90] : [0, 0, 0],
  );
  assert.ok(edge.check.compare(encodePng(edge.frame)).passed);
  const block = lightingFill(16, (x, y) => (x < 8 && y < 8 ? [120, 60, 0] : [240, 120, 0]));
  assert.ok(!block.check.compare(encodePng(block.frame)).passed);
});
