import { writeSettings, SCRIPTED_LIMIT, ledgerPath } from "../fixtures/env.ts";
import { paidRun } from "../../scripts/speech-check.ts";
import { SpendLimitError } from "../../src/spend.ts";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { VercelGateway } from "../../src/gateway/vercel.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { encodeWav } from "../../src/audio/engine.ts";
import { BudgetExceededError } from "../../src/budget.ts";
import { InputError } from "../../src/errors.ts";
import { checkSpeech, type SpeechCheck } from "../../src/speech-check.ts";

// @ts-expect-error The gateway compares by ear without spelling aliases.
export type GatewayAliases = Extract<SpeechCheck, { route: "gateway" }>["aliases"];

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

test("speech cap refuses before provider access", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 30) });
  await assert.rejects(
    checkSpeech({ route: "gateway", wav: clip(0.1), script: "Go", maxCostUsd: 0.00809 }),
    (error: unknown) => error instanceof BudgetExceededError && error.requestedUsd === 0.008091,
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
  });
  assert.equal(result.status, "unclear");
});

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
    wav: clip(0.1),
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

test("default check compares scripted Parakeet segments for free and rejects uncertain words", async (t) => {
  const source = `
    export async function loadTranscriber({ model, modelsDir }) {
      if (model !== "parakeet-tdt-0.6b-v3" || !modelsDir.endsWith("scripted")) throw Error();
      let calls = 0;
      return {
        async transcribe({ samples, sampleRate }) {
          if (!(samples instanceof Float32Array) || sampleRate !== 16000) throw Error();
          if (samples.length !== 25600 || !samples.subarray(4800, 20800).some(Boolean) ||
            samples.subarray(0, 4800).some(Boolean) || samples.subarray(20800).some(Boolean)) throw Error();
          return {
            segments: [{ text: "Margaret left" }, { text: "the key" }],
            warnings: calls++ ? [{ code: "language_unsupported" }] : []
          };
        }
      };
    }`;
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === "@clockgrove/groveconvert/media" || name === "sherpa-onnx-node")
        return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(source) };
      return next(name, context);
    },
  });
  t.after(() => hooks.deregister());
  const input = { wav: clip(0.1), modelsDir: "scripted", script: "Margaret left the old key" };
  const result = await checkSpeech(input);
  assert.equal(result.model, "parakeet-tdt-0.6b-v3");
  assert.equal(result.costUsd, 0);
  assert.equal(result.transcript, "Margaret left the key");
  assert.deepEqual(result.edits, [{ kind: "missing", expected: "old" }]);
  const uncertain = await checkSpeech({ ...input, script: result.transcript });
  assert.equal(uncertain.status, "unclear");
});

test("only audible local checks need the optional speech peers", async (t) => {
  const missing = new Error("missing peer");
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === "sherpa-onnx-node" || name === "@clockgrove/groveconvert/media") throw missing;
      return next(name, context);
    },
  });
  t.after(() => hooks.deregister());
  assert.equal((await checkSpeech({ wav: clip(0), script: "Go" })).status, "unclear");
  await assert.rejects(
    checkSpeech({ wav: clip(0.1), script: "Go" }),
    (error: unknown) => error instanceof InputError && error.cause === missing,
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
