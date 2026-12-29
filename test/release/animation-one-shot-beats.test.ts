import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAnimation } from "../../src/animation/qa.ts";
import { DEFAULT_THRESHOLDS } from "../../src/animation/templates.ts";
import type { MotionTemplate } from "../../src/animation/types.ts";
import { syntheticStrip } from "../fixtures/strip.ts";

test("one-shot ground contact and reported beats use the requested landing frame", () => {
  for (const [at, count, landing] of [
    [0.9, 4, 4],
    [0.8, 4, 3],
    [0.8, 6, 5],
    [0.95, 8, 8],
  ] as const) {
    const template: MotionTemplate = {
      name: "jump",
      loop: false,
      frames: { min: 4, max: 8 },
      beats: [{ name: "land", at, contact: true }],
      contact: "beats",
      silhouette: { min: 0, max: 1 },
    };
    for (const floatFrame of [1, landing]) {
      const frame = { width: 64, height: 64 };
      const { frames, anchor } = syntheticStrip({
        count,
        frame,
        style: "flat",
        motion: "idle",
        floatFrame,
      });
      const report = checkAnimation(
        { frames, anchor, frame, family: template.name },
        { template, thresholds: DEFAULT_THRESHOLDS, threshold: 128 },
      );
      const ground = report.reasons.filter((r) => r.check === "ground-contact");
      assert.deepEqual(
        ground.map((r) => r.passed),
        [floatFrame !== landing],
      );
      if (floatFrame === landing) assert.deepEqual(ground[0]?.frames, [landing]);
      assert.deepEqual(report.reasons.find((r) => r.check === "beats")?.frames, [landing]);
    }
  }
});
