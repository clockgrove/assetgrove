import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, getPixel, setPixel } from "../../src/image/raster.ts";
import { measure } from "../../src/puppet/measure.ts";

test("a wide cuff leaves only two rows of narrow forearm on the upper arm", () => {
  const arm = createRaster(30, 100);
  for (let y = 0; y < 100; y++) {
    const half = y <= 50 ? 10 : 4;
    for (let x = 15 - half; x < 15 + half; x++)
      setPixel(arm, x, y, y <= 50 ? [20, 40, 80, 255] : [180, 110, 90, 255]);
  }
  const top = { x: 15, y: 10 },
    elbow = { x: 15, y: 50 },
    end = { x: 15, y: 95 };
  const { parts } = measure(
    { head: arm, body: arm, open: arm, arm, thigh: arm },
    {
      neck: top,
      shoulder: top,
      farShoulder: top,
      hip: top,
      elbow,
      knee: elbow,
      hand: end,
      foot: end,
    },
  );
  assert.deepEqual(getPixel(parts.forearm, 15, 43), getPixel(arm, 15, 43));
  assert.deepEqual(getPixel(parts.arm, 15, 51), getPixel(arm, 15, 51));
  for (let y = 52; y < 100; y++)
    for (let x = 11; x < 19; x++) {
      assert.equal(getPixel(parts.arm, x, y)[3], 0);
      assert.deepEqual(getPixel(parts.forearm, x, y), getPixel(arm, x, y));
    }
});
