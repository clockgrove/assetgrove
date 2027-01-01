import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { resolveStyle } from "../../src/style.ts";
import { cutTurnaround } from "../../src/turnaround.ts";
import { figures } from "../fixtures/turnaround-ground.ts";

test("contrasting whiskers stay solid beside a half-covered coat strand", () => {
  const bg = [100, 148, 130] as const;
  for (const [coat, whisker] of [
    [
      [240, 230, 200],
      [20, 20, 20],
    ],
    [
      [60, 40, 25],
      [250, 250, 250],
    ],
  ] as const) {
    const mix = (i: 0 | 1 | 2) => Math.round((coat[i] + bg[i]) / 2);
    const sheet = figures(bg, (x, y) => {
      if (y < 32) return coat;
      if (x === 6 || (x >= 16 && x < 18) || (x >= 26 && x < 29)) return whisker;
      if (x === 44) return [mix(0), mix(1), mix(2)];
      return bg;
    });
    const cut = cutTurnaround(sheet, resolveStyle(undefined), { ground: "#649482" });
    assert.ok(cut.reasons.every((r) => r.passed));
    for (const image of Object.values(cut.views)) {
      for (let y = 36; y < 60; y++) {
        for (const x of [6, 16, 17, 26, 27, 28])
          assert.deepEqual(getPixel(image, x + 4, y), [...whisker, 255]);
        const hair = getPixel(image, 48, y);
        assert.ok(
          hair.every((v, i) => Math.abs(v - [...coat, 128][i]!) <= 1),
          String(hair),
        );
      }
    }
  }
});
