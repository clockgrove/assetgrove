import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { grain, lightingFill } from "./lighting-fill.ts";

test("a soft shadow stays dark on a dimmed noisy ground", () => {
  const noise = grain(8);
  const { frame, check } = lightingFill(256, (x, y) => {
    const level = 0.5 + 0.38 * Math.min(1, Math.max(0, (Math.hypot(x - 128, y - 128) - 6) / 8));
    return [240 * level, 120 * level, 0].map(noise);
  });
  assert.ok(check.convert(frame));
  assert.deepEqual(getPixel(frame, 128, 128), [0, 0, 0, 255]);
});
