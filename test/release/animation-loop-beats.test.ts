import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAnimation } from "../../src/animation/qa.ts";
import { BUILTIN_TEMPLATES, DEFAULT_THRESHOLDS } from "../../src/animation/templates.ts";
import { syntheticStrip } from "../fixtures/strip.ts";

test("built-in loops keep their beat frames at every supported count", () => {
  const frame = { width: 64, height: 64 };
  for (const template of BUILTIN_TEMPLATES) {
    for (let count = template.frames.min; count <= template.frames.max; count++) {
      const { frames, anchor } = syntheticStrip({ count, frame, style: "flat", motion: "idle" });
      const beats = (moments = template.beats) =>
        checkAnimation(
          { frames, anchor, frame, family: template.name },
          {
            template: { ...template, beats: moments },
            thresholds: DEFAULT_THRESHOLDS,
            threshold: 128,
          },
        ).reasons.find((r) => r.check === "beats");
      const expected = template.beats.map((beat) => (Math.round(beat.at * count) % count) + 1);
      if (count < template.beats.length) {
        assert.equal(beats()?.passed, false);
        // A short strip omits the mapping. Check each beat in isolation too.
        assert.deepEqual(
          template.beats.flatMap((beat) => beats([beat])?.frames),
          expected,
        );
      } else {
        assert.deepEqual(beats()?.frames, expected);
      }
    }
  }
});
