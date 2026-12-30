import assert from "node:assert/strict";
import { test } from "node:test";
import { planLookdev } from "../../src/model3d/lookdev/command.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

test("the look-dev cap covers every restyle, seasonal marking and identity call", () => {
  const profile = syntheticProfile({
    model3d: {
      format: "glb",
      units: "m",
      budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
      groom: {
        sizePx: 256,
        seasons: ["summer", "winter"],
        traits: { summer: "short", winter: "long" },
      },
    },
  });
  const { calls, estimateUsd } = planLookdev(profile, defaultRoutes);
  const costs = (operation: string) =>
    calls.filter((c) => c.operation === operation).map((c) => c.estimatedCostUsd);
  assert.deepEqual(
    costs("lookdev").map((cost) => Math.round(cost * 1e6)),
    Array(8).fill(114048),
  );
  assert.equal(costs("lookdev-marking").length, 64);
  assert.equal(costs("identity").length, 1);
  assert.equal(planLookdev(profile, defaultRoutes, estimateUsd - 0.001).withinCap, false);
  assert.equal(planLookdev(profile, defaultRoutes, estimateUsd).withinCap, true);
});
