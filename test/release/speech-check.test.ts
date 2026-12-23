import assert from "node:assert/strict";
import test from "node:test";
import { encodeWav } from "../../src/audio/engine.ts";
import { BudgetExceededError } from "../../src/budget.ts";
import { checkSpeech } from "../../src/speech-check.ts";

function clip(level: number) {
  return encodeWav({
    name: "line",
    sampleRate: 16000,
    bitDepth: "16",
    meta: {},
    channels: [Float64Array.from({ length: 16000 }, (_, i) => level * Math.sin(i / 10))],
  });
}

test("speech cap refuses before provider access", async () => {
  await assert.rejects(
    checkSpeech({ wav: clip(0.1), script: "Go", maxCostUsd: 0.009 }),
    (error: unknown) => error instanceof BudgetExceededError && error.requestedUsd === 0.01,
  );
});

test("silence is unclear without a charge", async () => {
  const result = await checkSpeech({ wav: clip(0), script: "Go", maxCostUsd: 0 });
  assert.equal(result.status, "unclear");
  assert.equal(result.costUsd, 0);
  assert.equal(result.transcript, "");
});
