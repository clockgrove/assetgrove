import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { imageGenerators } from "../../src/generators/image.ts";
import { stage } from "../../src/loop.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { drawSubject, scriptedProvider, syntheticWorld } from "../fixtures/synthetic.ts";

test("stage filters a still touching the left edge and offers one a pixel away", async () => {
  const world = await syntheticWorld();
  approveProfile(world.profile, { targetDir: world.targetDir });
  let gap = 0;
  const { run } = await stage({
    ...world,
    spec: { kind: "still", assetId: "den", animationFamily: "idle" },
    specDir: world.dir,
    routes: defaultRoutes,
    provider: scriptedProvider({ drawFrame: () => drawSubject(100, -20 + gap++) }),
    providerName: "scripted",
    generators: imageGenerators,
    candidates: 2,
  });
  assert.deepEqual(
    run.candidates.map((c) => c.id),
    ["c2"],
  );
  const rejected = run.rejections?.[0];
  assert.equal(rejected?.id, "c1");
  assert.equal(rejected.reasons.find((r) => r.check === "figure-edge")?.passed, false);
});
