import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { measureLimb } from "../fixtures/puppet-limb.ts";
import { sheet } from "../fixtures/puppet-motion.ts";
for (const s of [0.5, 2]) {
  const { point, box, pins } = sheet(s);
  test(`exposed joints rotate a round skin cap at ${s}x`, () => {
    const limb = box(60, 30, 40, 164);
    box(60, 30, 40, 70, limb, 20);
    const { parts, rig } = measureLimb(limb, box(50, 10, 60, 60), false, [
      pins[0],
      point(88, 110),
      pins[2],
    ]);
    for (const [joint, upper, lower] of [
      ["elbow", "arm", "forearm"],
      ["knee", "thigh", "shin"],
    ] as const) {
      assert.deepEqual(rig.joints[joint], pins[1]);
      for (let y = 90 * s; y < 130 * s; y++)
        for (let x = 60 * s; x < 100 * s; x++) {
          const inside = Math.hypot(x + 0.5 - 80 * s, y + 0.5 - 110 * s) <= 20 * s;
          assert.equal(getPixel(parts[upper], x, y)[3], y < 110 * s || inside ? 255 : 0);
          assert.equal(getPixel(parts[lower], x, y)[3], y < 110 * s ? 0 : 255);
        }
    }
  });
}
