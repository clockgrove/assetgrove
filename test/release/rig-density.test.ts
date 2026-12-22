import assert from "node:assert/strict";
import { test } from "node:test";
import type { Skeleton } from "../../src/model3d/rig/fit.ts";
import { stretchCheck } from "../../src/model3d/rig/qa.ts";
import { DEFAULT_RIG_QA } from "../../src/model3d/rig/template.ts";

test("subdividing a skin seam preserves the stretch verdict and still catches a tear", () => {
  // The seam spans [0,1]. Only its first tenth belongs to the smaller region.
  // Stretching that band affects under 1% on either side, counting whole faces exceeds it.
  for (const n of [1, 2, 4]) {
    const positions: number[] = [];
    const indices: number[] = [];
    const weights: number[] = [];
    const joints: number[] = [];
    for (const [start, end] of [
      [-20, 0],
      [0, 1],
      [1, 201],
    ] as const) {
      for (let i = 0; i < n; i++) {
        const v = positions.length / 3;
        for (const k of [i, i + 1]) {
          const x = start + ((end - start) * k) / n;
          const w = 0.55 - 0.5 * Math.max(0, Math.min(1, x));
          for (const y of [0, 1]) {
            positions.push(x, y, 0);
            weights.push(w, 1 - w, 0, 0);
            joints.push(0, 1, 0, 0);
          }
        }
        indices.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
      }
    }
    const facing = Float64Array.from(positions);
    const primitives = [{ first: 0, positions: facing, indices: Uint32Array.from(indices) }];
    const mesh = { facing, primitives, count: facing.length / 3, yaw: 0 };
    const skin = { joints: Uint16Array.from(joints), weights: Float32Array.from(weights) };
    for (const tear of [false, true]) {
      const vertices = facing.map((x, i) =>
        i % 3 ? x : x + 4 * Math.min(1, tear ? x : Math.max(0, x)),
      );
      const sample = { vertices, timeS: 0, phase: 0, joints: [], local: [] };
      const skeleton = { names: ["small", "large"] } as Skeleton;
      const result = stretchCheck("bend", [sample], skeleton, mesh, skin, DEFAULT_RIG_QA);
      assert.equal(result.passed, !tear, result.reason);
    }
  }
});
