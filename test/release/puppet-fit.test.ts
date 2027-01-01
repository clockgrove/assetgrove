import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster } from "../../src/image/raster.ts";
import { measure } from "../../src/puppet/measure.ts";
import { layers } from "../../src/puppet/runtime.ts";
import { sample, transform } from "../../src/puppet/geometry.ts";

for (const animal of [false, true]) {
  test(`striped ${animal ? "animal" : "human"} limbs preserve angled stance and overlap in motion`, () => {
    const leg = createRaster(30, 100);
    for (let y = 0; y < 100; y++)
      for (let x = 5; x < 25; x++) {
        const i = (y * 30 + x) * 4;
        leg.data[i] = y % 2 ? 200 : 10;
        leg.data[i + 3] = 255;
      }
    const top = { x: 14, y: 10 },
      middle = { x: 15, y: 50 },
      end = { x: 15, y: 95 };
    const { rig, parts } = measure(
      {
        head: leg,
        body: createRaster(30, 100),
        open: leg,
        arm: leg,
        thigh: leg,
        tail: animal ? leg : undefined,
      },
      {
        neck: top,
        shoulder: top,
        farShoulder: top,
        hip: top,
        elbow: middle,
        knee: middle,
        hand: end,
        foot: end,
        ...(animal ? { tail: top, farHip: top } : {}),
      },
    );
    for (const l of layers(rig, parts))
      if (!l.far) assert.deepEqual([l.angle, l.scale, l.x, l.y], [0, 1, 0, 0]);
    for (const [a, b] of [
      ["arm", "forearm"],
      ["thigh", "shin"],
    ] as const) {
      for (let i = 0; i < leg.data.length; i += 4) {
        const image = parts[b].data[i + 3] ? parts[b] : parts[a];
        assert.equal(image.data[i], leg.data[i]);
        assert.equal(image.data[i + 3], leg.data[i + 3]);
      }
      for (const gait of ["walk", "run"] as const)
        for (let tick = 0; tick < 10; tick++) {
          const pose = layers(rig, parts, (tick * rig.stride) / 10, false, false, gait);
          const upper = pose.find((l) => l.part === a && !l.far)!;
          const lower = pose.find((l) => l.part === b && !l.far)!;
          const p = transform(upper, middle.x, middle.y);
          for (let x = -5; x <= 5; x++)
            for (let y = -5; y <= 5; y++) {
              const pt = { x: p.x + x, y: p.y + y };
              assert.ok(sample(parts[b], lower, pt));
              if (y <= 1)
                assert.ok(
                  sample(parts[a], upper, transform(upper, middle.x + x + 0.5, middle.y + y + 0.5)),
                );
            }
        }
    }
  });
}
