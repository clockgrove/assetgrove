import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, getPixel, setPixel } from "../../src/image/raster.ts";
import { isolated, liftKey } from "../../src/puppet/cut.ts";
import { measure } from "../../src/puppet/measure.ts";
import { resolveStyle } from "../../src/style.ts";

test("animal edits preserve solid coat, shared joints and leg fades on magenta and under a cast", () => {
  for (const mode of ["magenta", "flat cast", "transparent cast"]) {
    const red = mode === "magenta";
    const side = createRaster(80, 220);
    const edit = createRaster(80, 220);
    for (let y = 0; y < 220; y++)
      for (let x = 0; x < 80; x++) {
        if (x >= 10 && x < 70 && y >= 5 && y < 215) {
          setPixel(
            side,
            x,
            y,
            red ? (x < 35 ? [130, 200, 0, 255] : [180, 120, 102, 255]) : [100, 100, 100, 255],
          );
          setPixel(
            edit,
            x,
            y,
            red ? (x < 35 ? [130, 200, 0, 255] : [180, 120, 102, 255]) : [110, 120, 108, 255],
          );
        } else if (mode !== "transparent cast")
          setPixel(edit, x, y, red ? [255, 0, 255, 255] : [0, 255, 0, 255]);
      }
    assert.equal(liftKey(side).colour, red ? "#FF00FF" : "#00FF00");
    const leg = isolated(edit, side, resolveStyle(undefined), true, "body");
    const root = { x: 40, y: 30 },
      middle = { x: 40, y: 130 },
      end = { x: 40, y: 210 };
    const { parts } = measure(
      { head: leg, body: leg, open: leg, arm: leg, thigh: leg, tail: leg },
      {
        neck: root,
        shoulder: root,
        farShoulder: root,
        hip: root,
        farHip: root,
        elbow: middle,
        knee: middle,
        hand: end,
        foot: end,
        tail: root,
      },
    );
    for (let y = 30; y < 45; y++) {
      assert.deepEqual(getPixel(parts.body, 40, y), getPixel(edit, 40, y), mode);
      const a = getPixel(parts.thigh, 40, y)[3];
      assert.ok(a > 0 && a < 255, mode);
    }
    for (const image of [parts.shin, parts.forearm])
      assert.equal(getPixel(image, 40, 120)[3], 255, mode);
  }
});
