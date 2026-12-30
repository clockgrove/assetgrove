import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { planStage } from "../../src/loop.ts";
import { character3dGenerator } from "../../src/model3d/generator.ts";
import { MODEL3D_FACING_OPERATION, defaultRoutes } from "../../src/routes.ts";
import type { AssetSpec, StyleBible, TargetProfile } from "../../src/types.ts";
import { PALETTE } from "../fixtures/synthetic.ts";

const profile: TargetProfile = {
  name: "synthetic-grove-3d",
  license: "MIT",
  frames: { width: 32, height: 32 },
  model3d: {
    format: "glb",
    budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
    forward: "+z",
    units: "m",
    turntable: { sizePx: 64 },
  },
  layout: {
    media: "characters/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
    manifest: "characters/{{spec.assetId}}/manifest.json",
  },
  manifest: { assetId: "{{spec.assetId}}" },
} as unknown as TargetProfile;

const spec: AssetSpec = {
  kind: "character-3d",
  assetId: "fern",
  subject: "fern",
  gait: "biped",
  clips: ["idle"],
} as AssetSpec;

const bible: StyleBible = {
  version: "2026-11-15",
  palette: PALETTE,
  references: [{ path: "refs/front.png", role: "front", subject: "fern", view: "front" }],
  perspective: "refs/perspective.png",
  subjects: { fern: { description: "a lean grey fox" } },
};
test("the facing decision is forecast for every candidate", () => {
  const plan = planStage({
    spec,
    bible,
    profile,
    routes: defaultRoutes,
    generators: [character3dGenerator],
    candidates: 2,
    capUsd: 5,
  });
  const facing = plan.perCandidate.filter((c) => c.operation === MODEL3D_FACING_OPERATION);
  assert.equal(facing.length, 1);
  assert.equal(facing[0]!.model, defaultRoutes[MODEL3D_FACING_OPERATION]!.model);
  assert.equal(
    plan.perCandidate[1]!.operation,
    MODEL3D_FACING_OPERATION,
    "right after the model call",
  );
  assert.equal(plan.calls, plan.perCandidate.length * 2);
});
