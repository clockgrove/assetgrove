import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { stillGenerator } from "../../src/generators/image.ts";
import { defaultRoutes, OPENAI_DEFAULT_ROUTES } from "../../src/routes.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

test("unsized lighting forecasts follow the developer's still shape", () => {
  const { frames: _, ...profile } = syntheticProfile();
  const spec = { kind: "still", assetId: "sky", fullFrame: true };
  const fixed = { ...OPENAI_DEFAULT_ROUTES["still"]!, fixedSize: true, size: "1536x1024" };
  const edit = OPENAI_DEFAULT_ROUTES["edit"]!;
  const providerOptions = { google: { imageConfig: { aspectRatio: "16:9" } } };
  const { size: _size, ...gemini } = defaultRoutes.still;
  for (const still of [fixed, { ...gemini, providerOptions }]) {
    const plan = stillGenerator.planCandidate(spec, profile, { ...defaultRoutes, still, edit });
    const costs = plan.filter((c) => c.operation === "edit").map((c) => c.estimatedCostUsd);
    assert.deepEqual(costs, [0.33576, 0.33576]);
  }
});
