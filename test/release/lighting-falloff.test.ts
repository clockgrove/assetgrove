import assert from "node:assert/strict";
import { test } from "node:test";
import { encodePng } from "../../src/image/raster.ts";
import { lightingFill } from "./lighting-fill.ts";

test("broad shadow falloff keeps a smooth boundary accepted by the ink check", () => {
  for (const noise of [0, 2]) {
    const { frame, check } = lightingFill(256, (x, y) => {
      const v = Math.round(
        48 + Math.min(72, 0.6 * Math.hypot(x - 128, y - 128)) + noise * Math.sin(x * 7 + y * 3),
      );
      return [2 * v, v, 0];
    });
    assert.ok(check.convert(frame));
    assert.ok(check.compare(encodePng(frame)).passed);
    assert.ok(frame.data.some((v, i) => i % 4 === 0 && v > 0 && v < 220));
  }
});
