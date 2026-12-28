import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

const aura = ["luna", "thalia", "orion", "apollo"];
test("Vercel lists Aura voices and refuses retired voices before dispatch", async (t) => {
  const provider = t.mock.fn(async () => ({ requestId: "unexpected" }));
  const ids = ["custom-voice", "alloy", "echo", "fable", "onyx", "nova", "shimmer"];
  for (const change of [
    ...ids.map((id) => ({ voice: { ...line.voice, id } })),
    ...["custom", "openai/tts-1"].map((model) => ({ route: { ...line.route, model } })),
  ]) {
    const result = await make({ ...line, ...change }, { ...ctx, provider });
    assert.ok(!result.ok);
    assert.equal(result.error, "invalid");
    assert.equal(result.costUsd, 0);
    assert.deepEqual(result.message?.split(": ")[1]?.split(", "), aura);
  }
  assert.equal(provider.mock.callCount(), 0);
});

test("Aura MP3 becomes a WAV for every Vercel stock voice", async () => {
  const audio = readFileSync(
    new URL("../fixtures/audio/tone-48k-stereo.mp3", import.meta.url),
    "base64",
  );
  for (const id of aura) {
    const result = await make(
      { ...line, voice: { ...line.voice, id } },
      { ...ctx, fetch: async () => Response.json({ audio }) },
    );
    assert.ok(result.ok);
    assert.equal(decodeAudio(result.value.bytes).sampleRate, 48000);
  }
});

test("Vercel Aura refuses non-English speech before dispatch", async (t) => {
  const provider = t.mock.fn(async () => ({ requestId: "unexpected" }));
  const result = await make({ ...line, language: "fr" }, { ...ctx, provider });
  assert.ok(!result.ok && result.unsupported === "language" && result.costUsd === 0);
  assert.equal(provider.mock.callCount(), 0);
});

test("speech refuses samples and cloning options before dispatch", async (t) => {
  const provider = t.mock.fn(async () => ({ requestId: "unexpected" }));
  const invalid = [
    { voice: { ...line.voice, settings: { speed: 1, clone: true } } },
    { voice: { ...line.voice, settings: { speed: 4.1 } } },
    { references: [{ role: "piece", mediaType: "audio/wav", bytes }] },
    { clone: true },
    { style: "impersonate" },
    { inputAudio: [bytes] },
  ] as Partial<MakeRequest>[];
  for (const extra of invalid) {
    assert.deepEqual(await make({ ...line, ...extra }, { ...ctx, provider }), {
      ok: false,
      error: "invalid",
      costUsd: 0,
    });
  }
  assert.equal(provider.mock.callCount(), 0);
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

test("Aura refuses a voice from another gateway or a speed it cannot reproduce", async (t) => {
  const fetch = t.mock.fn(async () => Response.error());
  const cloudflare = {
    ...line.route,
    gateway: "cloudflare",
    model: "@cf/deepgram/aura-2-en",
  } as const;
  const openrouter = { ...line.route, gateway: "openrouter" } as const;
  for (const [route, id, speed, message] of [
    [cloudflare, "aura-2-luna-en", 1, "luna, thalia, orion, apollo"],
    [cloudflare, "luna", 1.25, undefined],
    [
      openrouter,
      line.voice.id,
      1.25,
      "aura-2-luna-en, aura-2-thalia-en, aura-2-orion-en, aura-2-apollo-en",
    ],
  ] as const) {
    const result = await make(
      { ...line, route, voice: { id, settings: { speed } } },
      { ...ctx, fetch },
    );
    assert.equal(fetch.mock.callCount(), 0);
    assert.ok(!result.ok);
    assert.equal(result.error, "invalid");
    assert.equal(result.costUsd, 0);
    assert.equal(result.message?.split(": ")[1], message);
  }
});

const directed = {
  ...line,
  voice: { id: "Kore", settings: {} },
  route: { ...line.route, model: "google/gemini-3.8-flash-tts" },
  language: "en",
  delivery: "whispered",
};
const response = { requestId: "turn", media: { bytes, mediaType: "audio/wav" }, costUsd: 0.001 };

test("delivery reaches the speech SDK separately and unsupported routes refuse before spending", async () => {
  const posts: Request[] = [];
  const context: Context = {
    ...ctx,
    fetch: async (input, init) => {
      posts.push(new Request(input, init));
      return Response.json({ audio: Buffer.from(bytes).toString("base64") });
    },
  };
  assert.deepEqual(await make({ ...line, delivery: "afraid" }, context), {
    ok: false,
    error: "invalid",
    unsupported: "delivery",
    costUsd: 0,
  });
  const result = await make(directed, context);
  assert.ok(result.ok);
  assert.equal(posts.length, 1);
  assert.deepEqual(await posts[0]!.json(), {
    text: line.prompt,
    voice: "Kore",
    language: "en",
    instructions: "whispered",
    outputFormat: "wav",
  });
  assert.ok(!Buffer.from(result.value.bytes).includes("whispered"));
});

test("language history survives reuse and flags an unauditioned language", async () => {
  const context = { ...ctx, provider: async () => response };
  const audition = await make({ ...directed, language: "en-us" }, context);
  assert.ok(audition.ok);
  assert.deepEqual(audition.value.cast.auditionedLanguages, ["en-US"]);
  const reuse = await make({ ...directed, ...audition.value.cast, language: "fr" }, context);
  assert.ok(reuse.ok);
  assert.deepEqual(reuse.value.cast, audition.value.cast);
  assert.equal(reuse.value.warning, "not-auditioned-in-language");
});

test("phrase alignment measures audible boundaries and intervening silence", async () => {
  const audio = new wavefile.WaveFile();
  audio.fromScratch(1, 8000, "16", [0, 16384, ...Array(1200).fill(0), -16384, 0]);
  const result = await make(line, {
    ...ctx,
    provider: async () => ({ ...response, media: { ...response.media, bytes: audio.toBuffer() } }),
  });
  assert.ok(result.ok);
  assert.deepEqual(result.value.timing, {
    source: "aligned",
    unit: "phrase",
    start: 1 / 8000,
    end: 1203 / 8000,
    segments: [
      { words: "Stop.", start: 1 / 8000, end: 2 / 8000 },
      { words: "Wait.", start: 1202 / 8000, end: 1203 / 8000 },
    ],
  });
});

const turns = ["thalia", "luna", "thalia"].map((id, i) => ({
  speaker: id === "thalia" ? "A" : "B",
  prompt: String(i),
  cast: { route: line.route, voice: { id, settings: {} }, auditionedLanguages: ["en"] },
}));

test("conversation preserves speakers and cumulative times across alternating casts", async () => {
  const voices: string[] = [];
  const result = await speechLibrary.speakConversation(turns, {
    ...ctx,
    capUsd: 0.03,
    provider: async (call) => {
      voices.push(call.voice!.id);
      return response;
    },
  });
  assert.ok(result.ok);
  assert.equal(result.costUsd, 0.003);
  assert.deepEqual(voices, ["thalia", "luna", "thalia"]);
  assert.deepEqual(
    result.value.map((l) => [l.speaker, l.words, l.timing.start, l.timing.end]),
    turns.map((t, i) => [t.speaker, t.prompt, (i * 3) / 24000 + 1 / 24000, ((i + 1) * 3) / 24000]),
  );
});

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

test("provider word marks take precedence and must fit the recording", async () => {
  const segments = [
    { words: "Stop.", start: 0, end: 1 / 24000 },
    { words: "Wait.", start: 2 / 24000, end: 3 / 24000 },
  ];
  const speechMarks = { unit: "word" as const, segments };
  const context = { ...ctx, provider: async () => ({ ...response, speechMarks }) };
  const result = await make(line, context);
  assert.ok(result.ok);
  assert.deepEqual(result.value.timing, {
    ...speechMarks,
    source: "provider",
    start: 0,
    end: 3 / 24000,
  });
  segments[1]!.end = 1;
  assert.deepEqual(await make(line, context), {
    ok: false,
    error: "output",
    costUsd: 0.001,
    requestId: "turn",
  });
});

test("numeric punctuation cannot split a phrase at an unrelated pause", async () => {
  const audio = new wavefile.WaveFile();
  audio.fromScratch(1, 8000, "16", [16384, ...Array(1200).fill(0), -16384]);
  const prompt = "He paid $3.50 today.";
  const result = await make(
    { ...line, prompt },
    {
      ...ctx,
      provider: async () => ({
        ...response,
        media: { ...response.media, bytes: audio.toBuffer() },
      }),
    },
  );
  assert.ok(result.ok);
  assert.deepEqual(result.value.timing.segments, [{ words: prompt, start: 0, end: 1202 / 8000 }]);
});

test("provider marks cannot collapse transcript words", async () => {
  const speechMarks = {
    unit: "word" as const,
    segments: [{ words: "nowhere", start: 0, end: 3 / 24000 }],
  };
  const result = await make(
    { ...line, prompt: "now here" },
    {
      ...ctx,
      provider: async () => ({ ...response, speechMarks }),
    },
  );
  assert.deepEqual(result, { ok: false, error: "output", costUsd: 0.001, requestId: "turn" });
});

test("built-in conversation transport refuses mixed gateways before dispatch", async () => {
  const other = {
    ...turns[1]!,
    cast: {
      route: { ...line.route, gateway: "openrouter" as const, model: "deepgram/aura-2" },
      voice: { id: "aura-2-luna-en", settings: {} },
      auditionedLanguages: ["en"],
    },
  };
  let calls = 0;
  const result = await speechLibrary.speakConversation([turns[0]!, other], {
    ...ctx,
    capUsd: 0.02,
    fetch: async () => {
      calls++;
      throw new Error("unexpected dispatch");
    },
  });
  assert.equal(calls, 0);
  assert.deepEqual(result, { ok: false, error: "invalid", costUsd: 0 });
});

test("conversation accepts three ten-cent maxima at the thirty-cent cap", async () => {
  const lines = turns.map(({ cast, ...turn }) => ({
    ...turn,
    cast: { ...cast, route: { ...cast.route, maxCostUsd: 0.1 } },
  }));
  const result = await speechLibrary.speakConversation(lines, {
    ...ctx,
    capUsd: 0.3,
    provider: async () => response,
  });
  assert.ok(result.ok);
  assert.equal(result.value.length, 3);
});
