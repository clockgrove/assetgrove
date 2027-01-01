import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { resolveStyle } from "../../src/style.ts";
import { cutTurnaround } from "../../src/turnaround.ts";
import { figures } from "../fixtures/turnaround-ground.ts";

test("a nearby black nose does not tint dark whiskers", () => {
  const bg = [100, 148, 130] as const;
  for (const gap of [1, 5, 11]) {
    const sheet = figures(bg, (x, y) => {
      if (y < 32) return x < 36 && y < 32 - gap && y >= 12 ? [0, 0, 0] : [240, 230, 200];
      return x === 6 || (x >= 16 && x < 18) || (x >= 26 && x < 29) ? [20, 20, 20] : bg;
    });
    const cut = cutTurnaround(sheet, resolveStyle(undefined), { ground: "#649482" });
    assert.ok(cut.reasons.every((r) => r.passed));
    for (const image of Object.values(cut.views))
      for (let y = 36; y < 60; y++)
        for (const x of [6, 16, 17, 26, 27, 28])
          assert.deepEqual(getPixel(image, x + 4, y), [20, 20, 20, 255]);
  }
});
