import { writeSettings, SCRIPTED_LIMIT, ledgerPath } from "../fixtures/env.ts";
import { readFileSync } from "node:fs";
import { VercelGateway } from "../../src/gateway/vercel.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { encodeWav } from "../../src/audio/engine.ts";
import { BudgetExceededError } from "../../src/budget.ts";
import { checkSpeech } from "../../src/speech-check.ts";

function clip(level: number, steady = false) {
  return encodeWav({
    name: "line",
    sampleRate: 16000,
    bitDepth: "16",
    meta: {},
    channels: [
      Float64Array.from(
        { length: 16000 },
        (_, i) => level * Math.sin(i / 10) * (steady ? 1 : i / 16000),
      ),
    ],
  });
}

test("speech cap refuses before provider access", async () => {
  await assert.rejects(
    checkSpeech({ route: "gateway", wav: clip(0.1), script: "Go", maxCostUsd: 0.009 }),
    (error: unknown) => error instanceof BudgetExceededError && error.requestedUsd === 0.01,
  );
});

test("silence is unclear without a charge", async () => {
  const result = await checkSpeech({ route: "gateway", wav: clip(0), script: "Go", maxCostUsd: 0 });
  assert.equal(result.status, "unclear");
  assert.equal(result.costUsd, 0);
  assert.equal(result.transcript, "");
});

test("a steady tone cannot verify a local line", async () => {
  const result = await checkSpeech({
    wav: clip(0.1, true),
    script: "yes stop",
    vocabulary: ["go", "stop", "yes", "no"],
  });
  assert.equal(result.status, "unclear");
});

test("a scripted Gateway response settles the separate speech reservation", async (t) => {
  writeSettings({
    providers: { "vercel-ai-gateway": { keyAttached: true, limit: SCRIPTED_LIMIT } },
  });
  const call = t.mock.method(VercelGateway.prototype, "analyzeImages", async () => ({
    requestId: "synthetic",
    costUsd: 0.003,
    text: JSON.stringify({ clear: true, transcript: "open door" }),
  }));
  const result = await checkSpeech({
    route: "gateway",
    script: "close door",
    wav: clip(0.1),
    maxCostUsd: 0.01,
  });
  assert.equal(call.mock.callCount(), 1);
  assert.equal(result.costUsd, 0.003);
  assert.equal(result.status, "mismatch");
  assert.deepEqual(result.edits, [{ kind: "changed", expected: "close", heard: "open" }]);
  const entries = readFileSync(ledgerPath, "utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    entries.slice(-2).map((e) => [e.op, e.amountUsd ?? e.costUsd]),
    [
      ["reserve", 0.01],
      ["settle", 0.003],
    ],
  );
});
