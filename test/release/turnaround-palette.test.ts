import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHex } from "../../src/image/raster.ts";
import { figures, generate, requested } from "../fixtures/turnaround-ground.ts";

test("the sheet instruction keeps the ground clear of light, dark and colourful palettes", async () => {
  for (const palette of [
    ["#fff1d4", "#ffffff"],
    ["#101020", "#303030"],
    ["#303030", "#eeeeee", "#649482", "#8878a0", "#6688aa", "#b87c70"],
  ]) {
    const { candidate } = await generate(palette, (bg) => figures(bg, () => parseHex(palette[0]!)));
    assert.ok(candidate.passed);
    const [r, g, b] = requested(candidate.calls[0]!.prompt);
    for (const [x, y, z] of palette.map(parseHex)) assert.ok(Math.hypot(r - x, g - y, b - z) > 64);
  }
});
