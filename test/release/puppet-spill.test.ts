import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, getPixel, setPixel } from "../../src/image/raster.ts";
import { isolated } from "../../src/puppet/cut.ts";
import { resolveStyle } from "../../src/style.ts";

test("opaque soft edges and isolated 18% key dots lose green and magenta spill", () => {
  for (const animal of [true, false]) {
    const side = createRaster(60, 60);
    for (let y = 8; y < 52; y++)
      for (let x = 8; x < 52; x++) setPixel(side, x, y, [100, 100, 100, 255]);
    if (!animal) setPixel(side, 25, 25, [0, 255, 0, 255]);
    for (const flat of [true, false]) {
      const edit = createRaster(60, 60);
      for (let y = 0; y < 60; y++)
        for (let x = 0; x < 60; x++) {
          const d = Math.min(x, y, 59 - x, 59 - y);
          const spill = d < 8 ? 1 : d < 10 || (x === 30 && y === 30) ? 0.18 : 0;
          const low = Math.round(100 * (1 - spill)),
            high = low + Math.round(255 * spill);
          if (flat || d >= 8)
            setPixel(edit, x, y, animal ? [low, high, low, 255] : [high, low, high, 255]);
        }
      const clean = isolated(edit, side, resolveStyle(undefined), animal, "body");
      for (const x of [8, 9, 30]) {
        const [r, g, b, a] = getPixel(clean, x, 30);
        assert.ok(a > 0 && Math.max(r, g, b) - Math.min(r, g, b) <= 1, [x, r, g, b, a].join());
      }
    }
  }
});
