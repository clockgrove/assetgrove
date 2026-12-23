import assert from "node:assert/strict";
import { test } from "node:test";
import wavefile from "wavefile";
import { decodeAudio } from "../../src/audio/engine.ts";
import { make, type Context, type Request as MakeRequest } from "../../src/make.ts";
import { DIGITAL_SOURCE_TYPES, readDigitalSourceType } from "../../src/metadata.ts";

const line = {
  kind: "speech",
  prompt: "Stop.\nWait.",
  voice: { id: "nova", settings: { speed: 1.25 } },
  route: { gateway: "vercel", model: "openai/tts-1", maxCostUsd: 0.01 },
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
    voice: "nova",
    speed: 1.25,
    outputFormat: "wav",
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

test("speech refuses unlisted voices, samples and cloning options before dispatch", async () => {
  let calls = 0;
  const invalid = [
    { voice: { ...line.voice, id: "custom-voice" } },
    { voice: { ...line.voice, settings: { speed: 1, clone: true } } },
    { voice: { ...line.voice, settings: { speed: 4.1 } } },
    { references: [{ role: "piece", mediaType: "audio/wav", bytes }] },
    { clone: true },
    { style: "impersonate" },
    { inputAudio: [bytes] },
    { route: { ...line.route, model: "custom" } },
    { route: { ...line.route, gateway: "openrouter" } },
  ] as Partial<MakeRequest>[];
  for (const extra of invalid) {
    assert.deepEqual(
      await make(
        { ...line, ...extra },
        {
          ...ctx,
          provider: async () => {
            calls++;
            return { requestId: "unexpected" };
          },
        },
      ),
      { ok: false, error: "invalid", costUsd: 0 },
    );
  }
  assert.equal(calls, 0);
});

test("speech requires the byte forecast and the caller cap before charging", async () => {
  let calls = 0;
  const context = {
    ...ctx,
    capUsd: 0.00003,
    provider: async () => {
      calls++;
      return { requestId: "one", media: { mediaType: "audio/wav", bytes } };
    },
  };
  for (const maxCostUsd of [0.000029, 0.000031, 0.00003]) {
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

test("OpenRouter sends a stock Aura voice with data collection and fallback disabled", async () => {
  const route = { ...line.route, gateway: "openrouter", model: "deepgram/aura-2" } as const;
  const voice = { id: "aura-2-luna-en", settings: {} };
  const requests: Request[] = [];
  const type = "audio/pcm;rate=16000;channels=2";
  const headers = { "content-type": type, "x-generation-id": "gen-example" };
  const result = await make(
    { ...line, route, voice },
    {
      ...ctx,
      fetch: async (input, init) => {
        const req = new Request(input, init);
        requests.push(req);
        return req.method === "GET"
          ? Response.json({ data: { total_cost: 0.00033 } })
          : new Response(Uint8Array.of(0, 64, 0, 192), { headers });
      },
    },
  );
  assert.ok(result.ok);
  const audio = decodeAudio(result.value.bytes);
  assert.equal(audio.sampleRate, 16000);
  assert.deepEqual(audio.channels, [Float64Array.of(0.5), Float64Array.of(-0.5)]);
  assert.equal(result.costUsd, 0.00033);
  assert.equal(requests.length, 2);
  assert.equal(requests[0]!.url, "https://openrouter.ai/api/v1/audio/speech");
  assert.deepEqual(await requests[0]!.json(), {
    model: route.model,
    input: line.prompt,
    voice: voice.id,
    response_format: "pcm",
    provider: { data_collection: "deny", allow_fallbacks: false },
  });
  assert.equal(requests[1]!.url, "https://openrouter.ai/api/v1/generation?id=gen-example");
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

test("Aura refuses a voice from another gateway or a speed it cannot reproduce", async () => {
  const route = { ...line.route, gateway: "cloudflare", model: "@cf/deepgram/aura-2-en" } as const;
  for (const voice of [
    { id: "aura-2-luna-en", settings: {} },
    { id: "luna", settings: { speed: 1.25 } },
  ]) {
    assert.deepEqual(
      await make(
        { ...line, route, voice },
        {
          ...ctx,
          fetch: async () => {
            throw new Error();
          },
        },
      ),
      { ok: false, error: "invalid", costUsd: 0 },
    );
  }
});
