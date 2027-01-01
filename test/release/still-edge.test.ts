import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { imageGenerators } from "../../src/generators/image.ts";
import { stage } from "../../src/loop.ts";
import { defaultRoutes } from "../../src/routes.ts";
import {
  drawSubject,
  scriptedProvider,
  shelterSpec,
  syntheticWorld,
} from "../fixtures/synthetic.ts";

const still = { kind: "still", assetId: "den", animationFamily: "idle" };
for (const spec of [still, shelterSpec])
  test(`stage filters a ${spec.kind} touching the left edge and offers one a pixel away`, async () => {
    const world = await syntheticWorld();
    approveProfile(world.profile, { targetDir: world.targetDir });
    let gap = 0;
    const drawFrame = (f: number) => drawSubject(100, !f || f === 3 ? -20 + gap++ : 0);
    const { run } = await stage({
      ...world,
      spec,
      specDir: world.dir,
      routes: defaultRoutes,
      provider: scriptedProvider({ drawFrame }),
      providerName: "scripted",
      generators: imageGenerators,
      candidates: 2,
    });
    assert.equal(run.candidates.length, 1);
    assert.equal(run.rejections?.length, 1);
    const rejected = run.rejections[0]!;
    assert.notEqual(rejected.id, run.candidates[0]!.id);
    assert.equal(rejected.reasons.find((r) => r.check === "figure-edge")?.passed, false);
  });
