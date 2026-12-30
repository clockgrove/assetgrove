import assert from "node:assert/strict";
import { test } from "node:test";
import wavefile from "wavefile";
import { decodeAudio } from "../../src/audio/engine.ts";
import { make, type Context, type Request as MakeRequest } from "../../src/make.ts";
import * as speechLibrary from "../../src/make.ts";
import { DIGITAL_SOURCE_TYPES, readDigitalSourceType } from "../../src/metadata.ts";

const line = {
  kind: "speech",
  prompt: "Stop.\nWait.",
  voice: { id: "thalia", settings: { speed: 1.25 } },
  route: { gateway: "vercel", model: "deepgram/aura-2", maxCostUsd: 0.01 },
} satisfies MakeRequest;
const ctx: Context = {
  apiKey: "synthetic",
  accountId: "example",
  capUsd: 0.01,
  signal: new AbortController().signal,
  now: () => new Date(0),
};
const wav = new wavefile.WaveFile();
wav.fromScratch(1, 24000, "16", [0, 16384, -16384]);
wav.setTag("ICMT", line.prompt);
const bytes = wav.toBuffer();

test("make speaks the exact transcript via the Gateway SDK and keeps provenance outside the WAV", async () => {
  const posts: Request[] = [];
  const result = await make(line, {
    ...ctx,
    baseURL: "https://relay.example/v4/ai",
    fetch: async (input, init) => {
      posts.push(new Request(input, init));
      return Response.json({
        audio: Buffer.from(bytes).toString("base64"),
        providerMetadata: { gateway: { generationId: "gen_example", cost: "0.00015" } },
      });
    },
  });
  assert.equal(posts.length, 1);
  const post = posts[0]!;
  assert.equal(post.url, "https://relay.example/v4/ai/speech-model");
  assert.equal(post.headers.get("ai-model-id"), line.route.model);
  assert.equal(post.redirect, "error");
  assert.deepEqual(await post.json(), {
    text: line.prompt,
    voice: "thalia",
    speed: 1.25,
    outputFormat: "mp3",
  });
  assert.ok(result.ok);
  assert.deepEqual(result.provenance.voice, line.voice);
  assert.deepEqual(result.provenance.route, line.route);
  assert.equal(result.provenance.prompt, line.prompt);
  assert.equal(result.provenance.requestId, "gen_example");
  assert.equal(result.costUsd, 0.00015);
  const out = result.value;
  assert.equal(out.mediaType, "audio/wav");
  assert.deepEqual(decodeAudio(out.bytes).channels, [Float64Array.of(0, 0.5, -0.5)]);
  assert.ok(!Buffer.from(out.bytes).includes(line.prompt));
  assert.equal(readDigitalSourceType(out.bytes, out.mediaType), DIGITAL_SOURCE_TYPES.generated);
});

test("speech requires the byte forecast and the caller cap before charging", async () => {
  let calls = 0;
  const context = {
    ...ctx,
    capUsd: 0.00006,
    provider: async () => {
      calls++;
      return { requestId: "one", media: { mediaType: "audio/wav", bytes } };
    },
  };
  for (const maxCostUsd of [0.000059, 0.000061, 0.00006]) {
    const result = await make(
      { ...line, prompt: "é", route: { ...line.route, maxCostUsd } },
      context,
    );
    if (maxCostUsd === context.capUsd) assert.ok(result.ok);
    else assert.deepEqual(result, { ok: false, error: "cap", costUsd: 0 });
  }
  assert.equal(calls, 1);
});

test("cancelling submitted speech aborts the transport and leaves the charge unknown", async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers<AbortSignal>();
  const result = make(line, {
    ...ctx,
    signal: controller.signal,
    fetch: async (_, init) => {
      started.resolve(init!.signal!);
      return new Promise<Response>(() => {});
    },
  });
  const signal = await started.promise;
  controller.abort();
  assert.deepEqual(await result, { ok: false, error: "aborted", costUsd: "unknown" });
  assert.ok(signal.aborted);
});

test("Cloudflare speaks with the selected speaker, logging off and no invented receipt", async () => {
  const route = { ...line.route, gateway: "cloudflare", model: "@cf/deepgram/aura-2-en" } as const;
  const voice = { id: "thalia", settings: {} };
  const posts: Request[] = [];
  const result = await make(
    { ...line, route, voice },
    {
      ...ctx,
      fetch: async (input, init) => {
        posts.push(new Request(input, init));
        return new Response(Buffer.from(bytes), {
          headers: { "content-type": "audio/wav", "cf-aig-log-id": "example" },
        });
      },
    },
  );
  assert.ok(result.ok);
  assert.equal(result.costUsd, "unknown");
  assert.equal(result.provenance.requestId, "example");
  assert.deepEqual(result.provenance.voice, { id: "thalia", settings: { speed: 1 } });
  assert.equal(posts.length, 1);
  assert.equal(posts[0]!.url, "https://api.cloudflare.com/client/v4/accounts/example/ai/run");
  assert.equal(posts[0]!.headers.get("cf-aig-collect-log"), "false");
  assert.deepEqual(await posts[0]!.json(), {
    model: route.model,
    input: {
      text: line.prompt,
      speaker: voice.id,
      encoding: "linear16",
      container: "wav",
      sample_rate: 24000,
    },
  });
});

test("an unusable speech WAV keeps the charge and request ID without returning provider bytes", async () => {
  const result = await make(line, {
    ...ctx,
    provider: async () => ({
      requestId: "bad",
      costUsd: 0.001,
      media: { mediaType: "audio/wav", bytes: new Uint8Array() },
    }),
  });
  assert.deepEqual(result, { ok: false, error: "output", requestId: "bad", costUsd: 0.001 });
});
const response = { requestId: "turn", media: { bytes, mediaType: "audio/wav" }, costUsd: 0.001 };

const turns = ["thalia", "luna", "thalia"].map((id, i) => ({
  speaker: id === "thalia" ? "A" : "B",
  prompt: String(i),
  cast: { route: line.route, voice: { id, settings: {} }, auditionedLanguages: ["en"] },
}));

test("conversation preflights every turn and stops on cancellation with unknown spend", async () => {
  let calls = 0;
  const controller = new AbortController();
  const context = {
    ...ctx,
    signal: controller.signal,
    capUsd: 0.03,
    provider: async () => {
      calls++;
      controller.abort();
      return response;
    },
  };
  assert.deepEqual(await speechLibrary.speakConversation(turns, { ...context, capUsd: 0.029 }), {
    ok: false,
    error: "cap",
    costUsd: 0,
  });
  const last = { ...turns[2]!, delivery: "tired" };
  assert.deepEqual(await speechLibrary.speakConversation([...turns, last], context), {
    ok: false,
    error: "invalid",
    unsupported: "delivery",
    costUsd: 0,
  });
  assert.equal(calls, 0);
  assert.deepEqual(await speechLibrary.speakConversation(turns, context), {
    ok: false,
    error: "aborted",
    costUsd: "unknown",
  });
  assert.equal(calls, 1);
});
