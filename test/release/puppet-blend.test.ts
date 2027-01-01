import assert from "node:assert/strict";
import { test } from "node:test";
import { getPixel } from "../../src/image/raster.ts";
import { checks } from "../../src/puppet/measure.ts";
import { paint, type Layer } from "../../src/puppet/runtime.ts";
import { sheet } from "../fixtures/puppet-motion.ts";
for (const s of [0.5, 2]) {
  const { animal } = sheet(s);
  test(`upper legs feather inside the moving trunk and stay solid below at ${s}x`, () => {
    const { rig, parts, side } = animal();
    assert.ok(!checks(rig, parts, side).some((f) => f.name === "silhouette"));
    for (const gait of ["walk", "run"] as const)
      for (let i = 0; i < 100; i++) {
        const pose: Layer[] = [];
        paint(
          (_, l) => pose.push(l),
          rig,
          parts,
          (i * (gait === "walk" ? rig.stride : rig.runStride!)) / 100,
          false,
          false,
          gait,
        );
        const body = pose.find((l) => l.part === "body")!;
        for (const [part, blend, x] of [
          ["arm", "armBlend", 94],
          ["thigh", "thighBlend", 46],
        ] as const) {
          const upper = pose.find((l) => l.part === blend)!;
          assert.deepEqual(upper.clip, [
            { x: body.x + 40 * s, y: body.y + 30 * s, width: 100 * s, height: 64 * s },
          ]);
          assert.equal(getPixel(parts[blend]!, x * s, 60 * s)[3], 0);
          const mid = getPixel(parts[blend]!, (x + 8) * s, 60 * s)[3];
          assert.ok(mid > 0 && mid < 255);
          assert.equal(getPixel(parts[blend]!, (x + 18) * s, 60 * s)[3], 255);
          for (const l of pose.filter((l) => l.part === part)) {
            assert.ok(l.clip!.every((b) => b.y === body.y + 94 * s));
            assert.equal(getPixel(parts[part], x * s, 100 * s)[3], 255);
          }
        }
      }
  });
}
