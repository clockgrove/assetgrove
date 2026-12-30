import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { encodePng } from "../../src/image/raster.ts";
import { planStage } from "../../src/loop.ts";
import { character3dGenerator } from "../../src/model3d/generator.ts";
import { MODEL3D_FACING_OPERATION, defaultRoutes } from "../../src/routes.ts";
import type { AssetSpec, StyleBible, TargetProfile } from "../../src/types.ts";
import { PALETTE, drawSubject } from "../fixtures/synthetic.ts";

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

/** One reference of the subject, with its front view declared. */
async function world() {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-facing-")));
  await mkdir(join(dir, "refs"));
  await writeFile(join(dir, "refs", "front.png"), encodePng(drawSubject(64, 0)));
  const bible: StyleBible = {
    version: "2026-11-15",
    palette: PALETTE,
    references: [{ path: "refs/front.png", role: "front", subject: "fern", view: "front" }],
    perspective: "refs/perspective.png",
    subjects: { fern: { description: "a lean grey fox" } },
  };
  return { dir, bible };
}

test("the facing decision is forecast for every candidate", async () => {
  const w = await world();
  const plan = planStage({
    spec,
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.dir,
    profile,
    routes: defaultRoutes,
    provider: new ScriptedProvider({}),
    generators: [character3dGenerator],
    runsDir: join(w.dir, "runs"),
    candidates: 2,
    capUsd: 5,
    stateDir: join(w.dir, "state"),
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
