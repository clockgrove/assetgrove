import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PROFILE_PRESETS } from "../../src/init.ts";
import { parseGlb } from "../../src/model3d/glb.ts";
import { shapeModelHandoff } from "../../src/model3d/handoff.ts";
import { clipsCheck } from "../../src/model3d/lod/qa.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";

function model(...lengths: number[]) {
  return parseGlb(
    syntheticCharacter({
      clips: lengths.map((durationS) => ({ name: "open", durationS, loopClosed: false })),
    }),
  );
}

test("sampleOccurrence checks each equal-length take's output accessor", () => {
  const full = model(2, 2);
  assert.equal(clipsCheck(full, model(2, 2), 1).passed, true);
  for (const index of [0, 1]) {
    const level = model(2, 2);
    level.json.animations![index]!.samplers[0]!.output = level.json.accessors!.length;
    const check = clipsCheck(full, level, 1);
    assert.equal(check.check, "lod-1-clips");
    assert.equal(check.passed, false);
  }
});

test("rejectOccurrence fails when the second take is missing", () => {
  assert.equal(clipsCheck(model(2, 2), model(2), 1).passed, false);
});

test("rejectOccurrence fails when only the second take changes length", () => {
  assert.equal(clipsCheck(model(2, 2), model(2, 1.5), 1).passed, false);
});

test("handoff matches a partial reordered list by name and occurrence", async () => {
  const bytes = syntheticCharacter({
    clips: ["open", "idle", "open", "close"].map((name, i) => ({
      name,
      durationS: i + 1,
      loopClosed: false,
    })),
  });
  const clips = ["close", "open", "open"].map((name) => ({ name, durationMs: 0 }));
  const output = await shapeModelHandoff(PROFILE_PRESETS["model-3d"]!(), {
    bytes,
    fields: { clips },
    sidecars: [],
  });
  assert.deepEqual(output.fields["clips"], [
    { name: "close", durationMs: 4000 },
    { name: "open", durationMs: 1000 },
    { name: "open", durationMs: 3000 },
  ]);
});
