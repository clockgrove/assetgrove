import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster } from "../../src/image/raster.ts";
import { layers } from "../../src/puppet/runtime.ts";
import { sample, transform } from "../../src/puppet/geometry.ts";
import { measure } from "../../src/puppet/measure.ts";

test("animal legs fade over opaque coat for at least 15% of upper length", () => {
  const leg = createRaster(80, 220);
  for (let y = 0; y < 220; y++) leg.data.fill(255, 4 * y * 80, 4 * (y * 80 + 60));
  const root = { x: 30, y: 10 },
    middle = { x: 30, y: 110 },
    end = { x: 30, y: 210 };
  const { parts, rig } = measure(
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
      const i = (y * 80 + 30) * 4 + 3;
      assert.equal(parts.body.data[i], 255);
      const alpha = image.data[i]!;
      assert.ok(alpha > previous && alpha < 255);
      previous = alpha;
    }
  }

  for (const gait of ["walk", "run"] as const)
    for (let tick = 0; tick < 100; tick++) {
      const pose = layers(rig, parts, (rig.stride * tick) / 100, false, false, gait);
      const body = pose.find((l) => l.part === "body")!;
      for (const layer of pose)
        if (layer.part === "arm" || layer.part === "thigh") {
          for (let y = 0; y < 30; y++)
            for (let x = 0; x < 60; x++)
              if (parts[layer.part].data[4 * (80 * y + x) + 3] !== 255)
                assert.ok(sample(parts.body, body, transform(layer, x + 0.5, y + 0.5)));
        }
    }
});
