import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, getPixel, setPixel } from "../../src/image/raster.ts";
import { picture } from "../fixtures/coat.ts";
import { isolated, liftKey } from "../../src/puppet/cut.ts";
import { resolveStyle } from "../../src/style.ts";

test("opaque soft edges and isolated 18% key dots lose green and magenta spill", () => {
  for (const animal of [true, false]) {
    const side = createRaster(1024, 1024);
    for (let y = 8; y < 1016; y++)
      for (let x = 8; x < 1016; x++) setPixel(side, x, y, [100, 100, 100, 255]);
    if (!animal) setPixel(side, 25, 25, [0, 255, 0, 255]);
    for (const flat of [true, false]) {
      const edit = createRaster(1024, 1024);
      for (let y = 0; y < 1024; y++)
        for (let x = 0; x < 1024; x++) {
          const d = Math.min(x, y, 1023 - x, 1023 - y);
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

test("lifts retain approved olive paint and thin solid details without refusing a patch", () => {
  for (const transparent of [false, true]) {
    const side = picture(1, "#00ff00", () => [110, 140, 60], true);
    for (const [i, c] of [
      [255, 0, 255],
      [0, 0, 255],
      [255, 0, 0],
      [0, 255, 255],
      [255, 255, 0],
    ].entries())
      setPixel(side, 200 + i, 200, [...c, 255]);
    assert.equal(liftKey(side).colour, "#00FF00");
    const edit = picture(
      1,
      "#00ff00",
      (x, y) => {
        if (y >= 500) return x < 2 ? [90, 50, 30] : undefined;
        if (x >= 800) return y < 2 ? [255, 255, 255] : undefined;
        if (x < 12 && y >= 200 && y < 212) return [40, 220, 40];
        return x < 2 ? [28, 31, 29] : y < 14 ? [110, 140, 60] : [255, 241, 212];
      },
      transparent,
    );
    const clean = isolated(edit, side, resolveStyle(undefined), true, "body");
    for (const [x, y] of [
      [0, 100],
      [0, 550],
      [855, 0],
      [300, 0],
    ] as const)
      for (let i = 0; i < 2; i++)
        assert.deepEqual(
          getPixel(clean, 174 + x + i, 116 + y + i),
          getPixel(edit, 174 + x + i, 116 + y + i),
        );
  }
});
