import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { resolveStyle } from "../../src/style.ts";
import { cutTurnaround } from "../../src/turnaround.ts";
import { figures } from "../fixtures/turnaround-ground.ts";

test("a two-tone coat keeps its solid texture across the rim", () => {
  for (const stripe of [0, 2, 3]) {
    const paint = (x: number, y: number) =>
      (stripe ? Math.floor(x / stripe) : x + y) % 2
        ? ([60, 40, 25] as const)
        : ([72, 58, 42] as const);
    const cut = cutTurnaround(figures([100, 148, 130], paint), resolveStyle(undefined), {
      ground: "#649482",
    });
    assert.ok(cut.reasons.every((r) => r.passed));
    for (const image of Object.values(cut.views))
      for (let y = 0; y < 56; y++)
        for (let x = 0; x < 56; x++)
          assert.deepEqual(getPixel(image, x + 4, y + 4), [...paint(x, y), 255]);
  }
});
