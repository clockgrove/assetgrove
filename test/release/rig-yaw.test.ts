import assert from "node:assert/strict";
import { test } from "node:test";
import { checkLoop } from "../fixtures/rig-loop.ts";
import { syntheticQuadruped } from "../fixtures/quadruped.ts";

test("planted yaw on the shipped plantigrade keeps wrists within limits", async () => {
  const mesh = syntheticQuadruped();
  const reasons = await checkLoop(mesh, "assetgrove:quadruped-plantigrade", { yawDeg: 12 });
  assert.ok(reasons.some((r) => r.check === "joint-limits-pose"));
  for (const check of reasons) assert.equal(check.passed, true, check.reason);
});
