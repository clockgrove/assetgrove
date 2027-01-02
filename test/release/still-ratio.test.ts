import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { frameSize } from "../../src/frames.ts";
import { applyPlan, createPlan } from "../../src/planning.ts";
import { scriptedProvider, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const spec = { kind: "still", assetId: "fern" };

test("a still ratio keeps the profile's long edge and rounds the short edge", () => {
  const profile = { frames: { width: 60, height: 100 } };
  const frames = { width: 67, height: 100 };
  assert.deepEqual(frameSize({ ...spec, aspectRatio: "2:3", frames }, profile), frames);
  assert.deepEqual(frameSize(spec, profile), profile.frames);
  assert.deepEqual(frameSize({ ...spec, aspectRatio: "16:9" }, profile), {
    width: 100,
    height: 56,
  });
  for (const aspectRatio of ["0:1", "2:-1", "1.5:1", "3/2"])
    assert.throws(() => frameSize({ ...spec, aspectRatio }, profile), { name: "InputError" });
});

test("plan carries the brief ratio through apply and refuses a conflicting frame before spending", async () => {
  const world = await syntheticWorld();
  const biblePath = await syntheticBibleMd(world);
  const specPath = join(world.dir, "spec.json");
  const briefPath = join(world.dir, "brief.json");
  const templatePath = join(world.dir, "template.md");
  await writeFile(templatePath, "{{spec}}");
  await writeFile(briefPath, JSON.stringify({ aspectRatio: "2:3", ui: false }));
  const provider = scriptedProvider();
  const options = { biblePath, specPath, briefPath, templatePath };
  for (const width of [66, 68]) {
    await writeFile(specPath, JSON.stringify({ ...spec, frames: { width, height: 100 } }));
    await assert.rejects(
      createPlan({ ...options, provider }),
      (error: Error) => error.message.includes("2:3") && error.message.includes(`${width}x100`),
    );
    assert.equal(provider.calls.length, 0);
  }
  await writeFile(specPath, JSON.stringify(spec));
  const { plan } = await createPlan(options);
  const { run } = await applyPlan(plan, { provider, outDir: world.runsDir });
  assert.equal(run.spec.aspectRatio, "2:3");
  assert.partialDeepStrictEqual(run.candidates[0]!.fields, { frames: { width: 43, height: 64 } });
});
