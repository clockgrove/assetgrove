import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { resolveStyle } from "../../src/style.ts";
import { cutTurnaround } from "../../src/turnaround.ts";
import { figures } from "../fixtures/turnaround-ground.ts";

test("a uniform ground leaves a slightly shifted 40 pixel square open and a light marking solid", () => {
  const bg = [100, 148, 130] as const;
  const marking = [240, 230, 200] as const;
  for (const step of [1, 2, 3]) {
    const sheet = figures(bg, (x, y) => {
      if (x >= 8 && x < 48 && y >= 8 && y < 48) return [100 + step, 148 - step, 130 + step];
      if (x >= 12 && x < 44 && y >= 2 && y < 6) return marking;
      return [60, 40, 25];
    });
    const cut = cutTurnaround(sheet, resolveStyle(undefined), { ground: "#649482" });
    assert.ok(cut.reasons.every((r) => r.passed));
    for (const image of Object.values(cut.views)) {
      for (let y = 12; y < 52; y++)
        for (let x = 12; x < 52; x++) assert.equal(getPixel(image, x, y)[3], 0);
      assert.deepEqual(getPixel(image, 30, 8), [...marking, 255]);
    }
  }
});
