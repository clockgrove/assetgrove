import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel, parseHex } from "../../src/image/raster.ts";
import { figures, generate } from "../fixtures/turnaround-ground.ts";

test("a long hair without a solid core keeps its coat colour to the tip", async () => {
  for (const hex of ["#c86e32", "#c82828", "#783c14"]) {
    const coat = parseHex(hex);
    const { candidate, view } = await generate([hex], (bg) =>
      figures(bg, (x, y) => {
        if (y < 26) return coat;
        if (x < 20 || x >= 24) return bg;
        const a = x === 20 || x === 23 ? 0.3 : 0.8;
        const channel = (i: 0 | 1 | 2) => Math.round(a * coat[i] + (1 - a) * bg[i]);
        return [channel(0), channel(1), channel(2)];
      }),
    );
    assert.ok(candidate.passed);
    const image = await view("front");
    for (let y = 30; y < 60; y++)
      for (let x = 24; x < 28; x++) {
        const pixel = getPixel(image, x, y);
        const expected = [...coat, x === 24 || x === 27 ? 77 : 204];
        assert.ok(
          pixel.every((v, i) => Math.abs(v - expected[i]!) <= 3),
          String(pixel),
        );
      }
  }
});
