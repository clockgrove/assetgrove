import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { resolveStyle } from "../../src/style.ts";
import { cutTurnaround } from "../../src/turnaround.ts";
import { figures } from "../fixtures/turnaround-ground.ts";

test("an opaque reply without a requested ground keeps whiskers and cleans coat strands", () => {
  for (const bg of [
    [100, 148, 130],
    [0, 255, 0],
  ] as const) {
    const sheet = figures(bg, (x, y) => {
      if (y < 32) return [240, 230, 200];
      if (x === 6) return [20, 20, 20];
      if (x === 44)
        return [
          Math.round((240 + bg[0]) / 2),
          Math.round((230 + bg[1]) / 2),
          Math.round((200 + bg[2]) / 2),
        ];
      return bg;
    });
    const cut = cutTurnaround(sheet, resolveStyle(undefined));
    assert.ok(cut.reasons.every((r) => r.passed));
    for (const image of Object.values(cut.views))
      for (let y = 36; y < 60; y++) {
        assert.deepEqual(getPixel(image, 10, y), [20, 20, 20, 255]);
        const hair = getPixel(image, 48, y);
        assert.ok(
          hair.every((v, i) => Math.abs(v - [240, 230, 200, 128][i]!) <= 1),
          String(hair),
        );
      }
  }
});
