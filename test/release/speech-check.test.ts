import { writeSettings, SCRIPTED_LIMIT, ledgerPath } from "../fixtures/env.ts";
import { paidRun } from "../../scripts/speech-check.ts";
import { SpendLimitError } from "../../src/spend.ts";
import { readFileSync } from "node:fs";
import { VercelGateway } from "../../src/gateway/vercel.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { encodeWav } from "../../src/audio/engine.ts";
import { checkSpeech } from "../../src/speech-check.ts";

function clip() {
  return encodeWav({
    name: "line",
    sampleRate: 16000,
    bitDepth: "16",
    meta: {},
    channels: [
      Float64Array.from({ length: 16000 }, (_, i) => 0.1 * Math.sin(i / 10) * (i / 16000)),
    ],
  });
}

test("a scripted Gateway response settles the separate speech reservation", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 30) });
  writeSettings({
    providers: { "vercel-ai-gateway": { keyAttached: true, limit: SCRIPTED_LIMIT } },
  });
  const call = t.mock.method(VercelGateway.prototype, "analyzeImages", async () => ({
    requestId: "synthetic",
    costUsd: 0.0002,
    text: JSON.stringify({ heard: "open door", right: false, why: "open instead of close" }),
  }));
  const result = await checkSpeech({
    route: "gateway",
    script: "close door",
    wav: clip(),
    maxCostUsd: 0.01,
  });
  assert.equal(call.mock.callCount(), 1);
  assert.equal(result.costUsd, 0.0002);
  assert.equal(result.status, "mismatch");
  assert.equal(result.transcript, "open door");
  assert.equal(result.reason, "open instead of close");
  const [request] = call.mock.calls[0]!.arguments;
  assert.ok(request);
  assert.equal(request.model, "google/gemini-3.8-flash");
  assert.equal(request.images[0]!.mediaType, "audio/wav");
  assert.equal(request.reasoning, "low");
  assert.equal(request.maxOutputTokens, 2048);
  assert.ok(request.prompt.includes('<script>"close door"</script>'));
  const entries = readFileSync(ledgerPath, "utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    entries.slice(-2).map((e) => [e.op, e.amountUsd ?? e.costUsd]),
    [
      ["reserve", 0.008097],
      ["settle", 0.0002],
    ],
  );
});

test("paid benchmark respects the developer daily limit", () => {
  const relay = "https://relay.example";
  writeSettings({
    providers: {
      "vercel-ai-gateway": { baseURL: relay + "/v4/ai", keyAttached: true, limit: SCRIPTED_LIMIT },
    },
    caps: { dailyUsd: 0.005 },
  });
  const { budget } = paidRun(relay);
  assert.equal(budget.capUsd, 0.12);
  assert.throws(
    () => budget.reserve(0.01, "speech check", "vercel-ai-gateway:transcribe:test"),
    (error: unknown) =>
      error instanceof SpendLimitError && error.limit === "daily" && error.limitUsd === 0.005,
  );
});
