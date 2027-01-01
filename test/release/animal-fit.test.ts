import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster } from "../../src/image/raster.ts";
import { measure } from "../../src/puppet/measure.ts";

test("animal legs fade over opaque coat for at least 15% of upper length", () => {
  const leg = createRaster(10, 220);
  leg.data.fill(255);
  const root = { x: 5, y: 10 },
    middle = { x: 5, y: 110 },
    end = { x: 5, y: 210 };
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
  for (const image of [parts.arm, parts.thigh]) {
    let previous = 0;
    for (let y = 10; y < 30; y++) {
      const i = (y * 10 + 5) * 4 + 3;
      assert.equal(parts.body.data[i], 255);
      const alpha = image.data[i]!;
      assert.ok(alpha > previous && alpha < 255);
      previous = alpha;
    }
  }
});
