import assert from "node:assert/strict";
import { test } from "node:test";
import { transform } from "../../src/puppet/geometry.ts";
import { paint, type Layer } from "../../src/puppet/runtime.ts";
import { measureLimb } from "../fixtures/puppet-limb.ts";
import { sheet } from "../fixtures/puppet-motion.ts";
for (const s of [0.5, 2]) {
  const { box, pins } = sheet(s);
  test(`hidden legs take shorter planted steps below the hem at ${s}x`, () => {
    const leg = box(70, 30, 20, 164);
    const figure = (hem: number) => measureLimb(leg, box(50, 10, 60, hem - 10), false, [...pins]);
    const { rig, parts } = figure(174);
    assert.equal(figure(90).rig.stride, figure(30).rig.stride);
    assert.ok(rig.stride > 0 && rig.stride < figure(90).rig.stride);
    assert.equal(rig.runStride, rig.stride);
    for (const gait of ["walk", "run"] as const) {
      let previous: Layer | undefined;
      for (let i = 0; i <= 200; i++) {
        const pose: Layer[] = [];
        paint((_, l) => pose.push(l), rig, parts, (i * rig.stride) / 200, false, false, gait);
        const body = pose.find((l) => l.part === "body")!;
        for (const l of pose)
          if (l.part === "thigh" || l.part === "shin") assert.equal(l.clipY, body.y + 174 * s);
        const foot = pose.find((l) => l.part === "shin" && !l.far)!;
        if (previous && i > 10 && i <= 110) {
          const x = (previous.angle > 0 ? 90 : 70) * s;
          const from = transform(previous, x, 194 * s);
          const to = transform(foot, x, 194 * s);
          assert.ok(Math.abs(from.x - to.x) < 0.01 * s);
          assert.ok(Math.abs(from.y - 194 * s) < 1e-6);
        }
        previous = foot;
      }
    }
  });
}
