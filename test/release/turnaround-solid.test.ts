import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel, parseHex } from "../../src/image/raster.ts";
import { figures, generate } from "../fixtures/turnaround-ground.ts";

test("solid paint on the ground-to-coat line stays opaque across the rim", async () => {
  for (const [body, paint, width] of [
    ["#c82828", "#965e1e", 1],
    ["#c82828", "#965e1e", 3],
    ["#c86e32", "#aa842b", 3],
    ["#c82828", "#965e1e", 20],
  ] as const) {
    const solid = (x: number, y: number) =>
      width === 20 ? y >= 36 && x < width : Math.min(x, y, 55 - x, 55 - y) < width;
    const { candidate, view } = await generate(width === 1 ? [body, paint] : [body], (bg) =>
      figures(bg, (x, y) => parseHex(solid(x, y) ? paint : body)),
    );
    assert.ok(candidate.passed);
    const image = await view("front");
    for (let y = 0; y < 56; y++)
      for (let x = 0; x < 56; x++)
        if (solid(x, y)) assert.deepEqual(getPixel(image, x + 4, y + 4), [...parseHex(paint), 255]);
  }
});
