import assert from "node:assert/strict";
import { test } from "node:test";
import { deliverFullFrame } from "../../src/full-frame.ts";
import { resolveStyle } from "../../src/style.ts";
import { inks, lightingFill } from "./lighting-fill.ts";

test("both palette mappings keep a diagonal shadow on its ink pair", () => {
  for (const options of [{}, { style: resolveStyle({ color: { rule: "palette" } }, inks) }]) {
    const { frame, check } = lightingFill(64, (x, y) =>
      x < y * 0.43 + 7 ? [160, 80, 0] : [240, 120, 0],
    );
    const { strip } = deliverFullFrame(frame, {
      ...options,
      frame,
      palette: inks,
      beforeStyle: check.convert,
    });
    for (let i = 2; i < strip.data.length; i += 4) assert.equal(strip.data[i], 0);
  }
});
