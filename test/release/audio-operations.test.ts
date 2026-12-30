import assert from "node:assert/strict";
import { test } from "node:test";
import { sampleHash } from "../../src/audio/engine.ts";
import type { AudioItem } from "../../src/audio/engine.ts";
import { runAudioRecipe } from "../../src/audio/run.ts";
import { parseRecipe } from "../../src/transform/run.ts";

function item(channels: Float64Array[], sampleRate = 44100): AudioItem {
  return { name: "snd", channels, sampleRate, bitDepth: "32f", meta: {} };
}

function tone(seconds: number, sampleRate = 44100, amp = 0.5, freq = 440): Float64Array {
  const out = new Float64Array(Math.round(seconds * sampleRate));
  for (let i = 0; i < out.length; i++)
    out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  return out;
}

const recipeOf = (op: string, params: Record<string, unknown> = {}) =>
  parseRecipe({ steps: [{ op, params }] });

test("each audio operation is one recipe step with one provenance step, params resolved", async () => {
  const sound = item([tone(1)]);
  const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
    ["trim-silence", {}, { floorDb: -60, marginMs: 10 }],
    ["fade", {}, { inMs: 10, outMs: 10 }],
    [
      "gain",
      { target: -20, truePeakCeiling: -1, encoderHeadroom: 1 },
      { target: -20, truePeakCeiling: -1, encoderHeadroom: 1, measure: "integrated" },
    ],
    ["mono", {}, {}],
    ["resample", { sampleRate: 22050 }, { sampleRate: 22050, converter: "sinc-best" }],
    [
      "loop",
      { seconds: 0.5, crossfadeMs: 50, curve: "equal-power" },
      { seconds: 0.5, crossfadeMs: 50, curve: "equal-power" },
    ],
  ];
  for (const [op, params, resolved] of cases) {
    const { items, steps } = await runAudioRecipe(recipeOf(op, params), [sound]);
    assert.equal(steps.length, 1, op);
    const step = steps[0]!;
    assert.equal(step.op, op);
    assert.deepEqual(step.params, resolved);
    assert.deepEqual(step.engine, { name: "assetgrove-audio", version: "1.0.0" });
    assert.deepEqual(step.inputs, [sampleHash(sound)]);
    assert.deepEqual(step.outputs, items.map(sampleHash));
  }
});
