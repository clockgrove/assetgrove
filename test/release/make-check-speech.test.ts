import assert from "node:assert/strict";
import { hash } from "node:crypto";
import test from "node:test";
import { encodeWav } from "../../src/audio/engine.ts";
import { checkSpeech, type Context } from "../../src/make.ts";

function line(length = 16000, sampleRate = 16000) {
  const wav = encodeWav({
    name: "line",
    sampleRate,
    bitDepth: "16",
    meta: {},
    channels: [Float64Array.from({ length }, (_, i) => (Math.sin(i / 10) * i) / length)],
  });
  return { wav, script: "Go go home before dark" };
}
const ctx = { capUsd: 0.001, now: () => new Date(0), signal: new AbortController().signal };

test("Make speech context supplies the key and sends only audio and instructions", async () => {
  const input = line(24000, 24000);
  const reads = new Set<string>();
  const fetch: typeof globalThis.fetch = async (_, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), "Bearer synthetic");
    assert.deepEqual(
      [...headers.keys()].filter((k) => k.startsWith("ai-o11y-") || k === "x-vercel-oidc-token"),
      [],
    );
    assert.equal(headers.get("ai-language-model-id"), "google/gemini-2.5-flash-lite");
    assert.equal(init?.redirect, "error");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.maxOutputTokens, 512);
    assert.equal(body.responseFormat.type, "json");
    assert.equal(body.prompt[0].content[1].data.type, "data");
    assert.equal(String(init?.body).includes(input.script), false);
    assert.ok(String(init?.body).includes("audio/wav"));
    return Response.json(
      {
        content: [
          { type: "text", text: JSON.stringify({ clear: true, transcript: input.script }) },
        ],
        warnings: [],
        finishReason: { unified: "stop", raw: "stop" },
        usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
        providerMetadata: { gateway: { generationId: "g", cost: "0.0002" } },
      },
      { headers: { "x-generation-id": "g" } },
    );
  };
  assert.deepEqual(await checkSpeech(input, { ...ctx, fetch }), {
    ok: false,
    error: "invalid",
    costUsd: 0,
  });
  const original = process.env;
  process.env = new Proxy(
    { VERCEL_ENV: "preview", VERCEL_OIDC_TOKEN: "synthetic" },
    {
      get(target, key, receiver) {
        if (typeof key === "string" && key.startsWith("VERCEL_")) reads.add(key);
        return Reflect.get(target, key, receiver);
      },
    },
  );
  let result;
  try {
    result = await checkSpeech(input, { ...ctx, apiKey: "synthetic", fetch });
  } finally {
    process.env = original;
  }
  assert.deepEqual([...reads], []);
  assert.ok(result.ok);
  const ref = result.provenance?.references[0];
  assert.equal(ref?.sha256, hash("sha256", input.wav));
  assert.ok(ref?.sentSha256 && ref.sentSha256 !== ref.sha256);
  assert.equal(result.costUsd, 0.0002);
  assert.equal(result.value.status, "pass");
});

test("Make speech cancellation stops waiting for a replacement provider", async () => {
  const controller = new AbortController();
  const pending = checkSpeech(line(), {
    ...ctx,
    signal: controller.signal,
    provider: async (_, signal) => {
      assert.equal(signal, controller.signal);
      controller.abort();
      return new Promise<never>(() => {});
    },
  });
  assert.deepEqual(await pending, { ok: false, error: "aborted", costUsd: "unknown" });
});

test("Make speech comparison preserves edits and rejects unclear recognition", async () => {
  const input = line();
  const transcript = "Go home after dark now";
  for (const clear of [true, false]) {
    const result = await checkSpeech(input, {
      ...ctx,
      provider: async () => ({
        requestId: "a",
        text: JSON.stringify({ clear, transcript: clear ? transcript : input.script }),
      }),
    });
    assert.ok(result.ok);
    assert.equal(result.costUsd, "unknown");
    assert.deepEqual(
      result.value,
      clear
        ? {
            transcript,
            status: "mismatch",
            edits: [
              { kind: "missing", expected: "Go" },
              { kind: "changed", expected: "before", heard: "after" },
              { kind: "added", heard: "now" },
            ],
          }
        : { transcript: "", status: "unclear", edits: [] },
    );
  }
});

test("Make speech ceiling rounds duration up and refuses before submission", async () => {
  const sent: number[] = [];
  const provider: Context["provider"] = async (call) => {
    assert.equal(call.maxOutputTokens, 512);
    sent.push(call.route.maxCostUsd);
    return { requestId: "a", text: "{}" };
  };
  for (const [length, capUsd] of [
    [16000, 0.000266],
    [16001, 0.000276],
  ] as const) {
    assert.ok(capUsd < 0.01);
    const input = line(length);
    assert.deepEqual(await checkSpeech(input, { ...ctx, provider, capUsd: capUsd - 0.000001 }), {
      ok: false,
      error: "cap",
      costUsd: 0,
    });
    assert.ok((await checkSpeech(input, { ...ctx, provider, capUsd })).ok);
  }
  assert.deepEqual(sent, [0.000266, 0.000276]);
});
