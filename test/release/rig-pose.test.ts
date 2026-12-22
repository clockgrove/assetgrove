import assert from "node:assert/strict";
import { test } from "node:test";
import { parseGlb } from "../../src/model3d/glb.ts";
import { bakeMesh, fitSkeleton, skinWeights, soles } from "../../src/model3d/rig/fit.ts";
import { generateGait } from "../../src/model3d/rig/gait.ts";
import { generateMotion } from "../../src/model3d/rig/motion.ts";
import { quadrupedTemplate, syntheticQuadruped, walkGait } from "../fixtures/quadruped.ts";

test("moving bind pivots inside the body preserves every declared leg rotation", () => {
  const mesh = bakeMesh(parseGlb(syntheticQuadruped({})), 0);
  const bind = fitSkeleton(quadrupedTemplate(), mesh);
  const skin = skinWeights(bind, mesh);
  const sole = soles(bind, mesh, skin);
  const idle = { loop: true, durationS: 1, keys: [{ at: 0, pose: {} }] };
  const rotations = () => [
    generateGait("walk", walkGait(), bind, mesh, sole, skin).rotations,
    generateMotion("idle", idle, {}, bind, mesh, sole, skin).rotations,
  ];
  const before = rotations();
  for (const { chain } of bind.feet) bind.rest[chain[1]]![2] += 0.02 * bind.bodyLength;
  assert.deepEqual(rotations(), before);
});
