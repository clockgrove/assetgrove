import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodeAudio } from "../../src/audio/engine.ts";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ProviderError } from "../../src/errors.ts";
import { ProviderQuotaError } from "../../src/gateway/failure.ts";
import { OPENROUTER_BASE_URL, OpenRouterProvider, pcmWav } from "../../src/gateway/openrouter.ts";
import { checkLimit } from "../../src/limits.ts";
import { openrouterAdapter } from "../../src/providers/adapter.ts";
import { ProviderSet } from "../../src/providers/set.ts";
import type { Clearance } from "../../src/runs/journal.ts";
import { Journal, withRunScope } from "../../src/runs/journal.ts";
import { cli } from "../../src/testing/cli.ts";

const KEY = "sk-or-synthetic-0123456789";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

interface Sent {
  path: string;
  method: string;
  auth: string | null;
  body: Record<string, unknown> | undefined;
}

/** A `fetch` answering each "METHOD path" (query left out) from a script, the last answer repeating. */
function fake(script: Record<string, Array<() => Response>>) {
  const sent: Sent[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.origin + url.pathname.slice(0, 7), OPENROUTER_BASE_URL);
    const path = url.pathname.slice("/api/v1".length);
    const text = await request.text();
    sent.push({
      path: `${path}${url.search}`,
      method: request.method,
      auth: request.headers.get("authorization"),
      body: text === "" ? undefined : (JSON.parse(text) as Record<string, unknown>),
    });
    const queue = script[`${request.method} ${path}`];
    if (queue === undefined) throw new Error(`unscripted ${request.method} ${path}`);
    return (queue.length > 1 ? queue.shift()! : queue[0]!)();
  };
  return { sent, impl: impl as typeof fetch };
}

const json =
  (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });

const BILLING = {
  adapter: "openrouter",
  providerId: "openrouter",
  paid: true,
  settle: "reported",
  reconcile: "lookup",
} as const;

const provider = (impl: typeof fetch, extra: { apiKey?: string; keyAttached?: boolean } = {}) =>
  new OpenRouterProvider({ apiKey: KEY, fetch: impl, ...extra });

const IMAGE_ANSWER = json(
  {
    created: 1,
    data: [{ b64_json: Buffer.from(PNG).toString("base64"), media_type: "image/png" }],
    usage: {
      prompt_tokens: 1200,
      completion_tokens: 2085,
      total_tokens: 3285,
      completion_tokens_details: { reasoning_tokens: 965 },
      cost: 0.0408525,
    },
  },
  200,
  { "x-generation-id": "gen-img-1" },
);
const IMAGE_REQUEST = {
  model: "google/gemini-nano-banana-3",
  prompt: "a fox, front view",
  references: [{ mediaType: "image/png", bytes: PNG }],
  languageImage: { aspectRatio: "1:1", imageSize: "1K", maxOutputTokens: 4096 },
};
/** A route's own options trying to undo the call's model, answer format and data-collection deny. */
const OVERRIDES = {
  openrouter: {
    provider: { data_collection: "allow" },
    model: "x/other",
    response_format: "url",
  },
};

test("an image goes to the images API with its references, ratio and tier, data collection denied, and settles at the reported cost", async () => {
  const f = fake({ "POST /images": [IMAGE_ANSWER] });
  const result = await provider(f.impl).generateImage({
    ...IMAGE_REQUEST,
    providerOptions: OVERRIDES,
  });
  const [call] = f.sent;
  assert.equal(call!.auth, `Bearer ${KEY}`);
  assert.deepEqual(call!.body, {
    model: "google/gemini-nano-banana-3",
    prompt: "a fox, front view",
    input_references: [
      {
        type: "image_url",
        image_url: { url: `data:image/png;base64,${Buffer.from(PNG).toString("base64")}` },
      },
    ],
    aspect_ratio: "1:1",
    resolution: "1K",
    response_format: "b64_json",
    provider: { data_collection: "deny" },
  });
  assert.deepEqual(result.images, [{ mediaType: "image/png", bytes: PNG }]);
  assert.deepEqual(
    [result.requestId, result.requestIdSource, result.costUsd],
    ["gen-img-1", "provider", 0.0408525],
  );
  assert.deepEqual(result.tokens, { input: 1200, output: 2085, reasoning: 965 });
});

const VISION_ANSWER = json({
  id: "gen-v-1",
  object: "chat.completion",
  created: 1,
  model: "google/gemini-3-flash-preview",
  choices: [
    {
      index: 0,
      finish_reason: "stop",
      logprobs: null,
      message: { role: "assistant", content: '{"ok":1}' },
    },
  ],
  system_fingerprint: null,
  usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13, cost: 0.0002 },
});
const VISION_REQUEST = {
  model: "google/gemini-3-flash-preview",
  prompt: "is it a fox?",
  images: [{ mediaType: "image/png", bytes: PNG }],
  json: true as const,
  maxOutputTokens: 512,
};

test("vision asks chat completions with image parts and JSON, data collection denied, the call's own fields kept", async () => {
  const f = fake({ "POST /chat/completions": [VISION_ANSWER] });
  const result = await provider(f.impl).analyzeImages({
    ...VISION_REQUEST,
    providerOptions: {
      openrouter: {
        ...OVERRIDES.openrouter,
        messages: [],
        provider: { data_collection: "allow", sort: "price" },
      },
    },
  });
  const body = f.sent[0]!.body!;
  assert.equal(body["model"], "google/gemini-3-flash-preview");
  assert.deepEqual(body["provider"], { data_collection: "deny", sort: "price" });
  assert.deepEqual(body["response_format"], { type: "json_object" });
  assert.equal(body["max_tokens"], 512);
  const [message] = body["messages"] as Array<{ content: Array<{ type: string }> }>;
  assert.deepEqual(
    message!.content.map((p) => p.type),
    ["text", "image_url"],
  );
  assert.deepEqual(
    [result.text, result.requestId, result.costUsd],
    ['{"ok":1}', "gen-v-1", 0.0002],
  );
});

test("a decision goes to the Decisions API: a Boolean as noul, images as referenced assets; a refusal is an error", async () => {
  const answer = (a: unknown) =>
    json({
      id: "gen-d-1",
      model: "perplexity/pplx-decider-v1.2",
      answers: { answer: a },
      usage: { input_tokens: 400, output_tokens: 0, cost: 0.000008 },
    });
  const f = fake({
    "POST /decisions": [
      answer({ type: "noul", noul: 0.91, confidence: 0.8 }),
      answer({ type: "refusal" }),
      json({}, 429, { "Retry-After": "7" }),
    ],
  });
  const p = provider(f.impl);
  const request = {
    model: "perplexity/pplx-decider-v1.2",
    prompt: "the candidate",
    images: [{ mediaType: "image/png", bytes: PNG }],
    question: { type: "boolean" as const, instructions: "Is it one fox?", whenTrue: "one fox" },
  };
  const result = await p.decide(request);
  assert.deepEqual(f.sent[0]!.body, {
    model: "perplexity/pplx-decider-v1.2",
    state: ["the candidate", "image-1"],
    assets: {
      "image-1": { type: "image", format: "png", data_base64: Buffer.from(PNG).toString("base64") },
    },
    questions: {
      answer: { type: "noul", instructions: "Is it one fox?", criteria: { true: "one fox" } },
    },
    provider: { data_collection: "deny" },
  });
  assert.deepEqual(result.answer, { type: "boolean", probability: 0.91 });
  assert.deepEqual(
    [result.confidence, result.costUsd, result.requestId],
    [0.8, 0.000008, "gen-d-1"],
  );
  await assert.rejects(p.decide(request), ProviderError);
  await assert.rejects(p.decide(request), { retryAfterMs: 7000 });
  for (const code of ["UND_ERR_BODY_TIMEOUT", "UND_ERR_CONNECT_TIMEOUT", "ETIMEDOUT"]) {
    const offline = provider(async () => {
      throw new TypeError("fetch failed", { cause: { code } });
    });
    await assert.rejects(offline.decide(request), { providerCode: "timeout" });
  }
});

/** Interleaved 16-bit stereo PCM: two frames. */
const PCM = new Uint8Array(new Int16Array([1000, -1000, 16384, -16384]).buffer);
const speech = (headers: Record<string, string>) => () =>
  new Response(PCM, { status: 200, headers });

test("audio asks Seed Audio for raw PCM, keeps it as a WAV at its rate and channels, and settles at the generation's recorded cost, else estimates its listed price", async () => {
  const pcmType = "audio/pcm;rate=24000;channels=2";
  const f = fake({
    "POST /audio/speech": [speech({ "content-type": pcmType, "x-generation-id": "gen-a-1" })],
    "GET /generation": [
      json({ data: { id: "gen-a-1", total_cost: 0.00695 } }),
      json({ error: { code: 404, message: "not found" } }, 404),
    ],
  });
  const p = provider(f.impl);
  const request = { model: "bytedance-seed/seed-audio-1-0", prompt: "a dog barks", durationS: 3 };
  const first = await p.generateAudio({ ...request, providerOptions: OVERRIDES });
  assert.deepEqual(f.sent[0]!.body, {
    model: "bytedance-seed/seed-audio-1-0",
    input: "a dog barks",
    response_format: "pcm",
    provider: { data_collection: "deny" },
  });
  assert.equal(f.sent[1]!.path, "/generation?id=gen-a-1");
  const decoded = decodeAudio(first.audio.bytes);
  assert.deepEqual(
    [first.audio.mediaType, decoded.sampleRate, decoded.channels.length, decoded.bitDepth],
    ["audio/wav", 24000, 2, "16"],
  );
  assert.deepEqual(
    [...decoded.channels[0]!].map((s) => Math.round(s * 32768)),
    [1000, 16384],
  );
  assert.deepEqual([first.requestId, first.costUsd], ["gen-a-1", 0.00695]);
  // Not recorded yet: an estimate at the listed $0.0025 a second for the two frames returned.
  const second = await p.generateAudio(request);
  assert.deepEqual([second.costUsd, second.estimateUsd], [undefined, (2 / 24000) * 0.0025]);
  // A duration past 120 s, an unknown model and MP3 are refused.
  await assert.rejects(p.generateAudio({ ...request, durationS: 121 }), /at most 120 seconds/);
  await assert.rejects(p.generateAudio({ ...request, model: "x/y" }), /unknown audio model/);
  const mp3 = fake({ "POST /audio/speech": [speech({ "content-type": "audio/mpeg" })] });
  await assert.rejects(provider(mp3.impl).generateAudio(request), /not raw PCM/);
  // No channels (which would loop forever), a missing parameter, or too many channels: refused.
  for (const type of [
    "audio/pcm;rate=24000;channels=0",
    "audio/pcm;rate=24000",
    "audio/pcm;channels=2;rate=",
    "audio/pcm;rate=24000;channels=9",
  ])
    assert.throws(
      () => pcmWav(PCM, type),
      (e: Error) => e instanceof ProviderError && e.message.includes(type),
      type,
    );
});

test("through core, an OpenRouter audio call made from settings passes intake and settles at the generation's cost, else as an estimate reconcile settles later", async () => {
  const f = fake({
    "POST /audio/speech": [
      speech({ "content-type": "audio/pcm;rate=24000;channels=2", "x-generation-id": "gen-c-1" }),
    ],
    "GET /generation": [
      json({ data: { id: "gen-c-1", total_cost: 0.004 } }),
      json({ error: { code: 404, message: "not found" } }, 404),
      json({ data: { id: "gen-c-1", total_cost: 0.0042 } }),
    ],
  });
  const realFetch = globalThis.fetch;
  globalThis.fetch = f.impl;
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "openrouter-")));
  try {
    const set = ProviderSet.fromSettings(
      {
        providers: { openrouter: { limit: { kind: "key-budget", usd: 20, period: "monthly" } } },
        roles: {},
        routes: {},
        path: "settings.json",
      } as never,
      { env: { OPENROUTER_API_KEY: KEY } },
    );
    const caller = new Caller({ provider: set, budget: new Budget(5), routes: set.routes });
    const clearance = { digest: "d", record: {} } as unknown as Clearance;
    const audio = (prompt: string) =>
      withRunScope({ journal: new Journal(dir, "run-1"), clearance }, () =>
        caller.audio("audio", prompt, { parameters: { durationS: 3 } }),
      );
    assert.equal((await audio("a dog barks")).mediaType, "audio/wav");
    await audio("a cat purrs");
    const [found, missed] = caller.records.map((r) => [r.costUsd, r.costSource, r.requestId]);
    assert.deepEqual(found, [0.004, "provider", "gen-c-1"]);
    // The lookup missed: the listed price for the two frames, as an estimate reconcile re-settles
    // (reconcile.test.ts) at the cost the billing's lookup then finds.
    assert.deepEqual(missed, [(2 / 24000) * 0.0025, "estimate", "gen-c-1"]);
    const billing = set.configured.find((c) => c.id === "openrouter")!.provider.billing;
    assert.equal(await billing.callCost!("gen-c-1"), 0.0042);
  } finally {
    globalThis.fetch = realFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

test("with keyAttached no Authorization is sent; with neither key nor attachment the call fails naming the variable, sending nothing", async () => {
  const f = fake({
    "GET /key": [json({ data: keyData(20, "monthly") })],
    "POST /images": [IMAGE_ANSWER],
    "POST /chat/completions": [VISION_ANSWER],
    "POST /audio/speech": [
      speech({ "content-type": "audio/pcm;rate=24000;channels=2", "x-generation-id": "gen-k-1" }),
    ],
    "GET /generation": [json({ data: { id: "gen-k-1", total_cost: 0.001 } })],
  });
  const attached = provider(f.impl, { apiKey: undefined, keyAttached: true });
  await attached.keyReading();
  await attached.generateImage(IMAGE_REQUEST);
  await attached.analyzeImages(VISION_REQUEST);
  await attached.generateAudio({ model: "bytedance-seed/seed-audio-1-0", prompt: "x" });
  assert.deepEqual(
    f.sent.map((s) => [s.path.split("?")[0], s.auth]),
    ["/key", "/images", "/chat/completions", "/audio/speech", "/generation"].map((p) => [p, null]),
  );
  const none = fake({});
  await assert.rejects(
    provider(none.impl, { apiKey: undefined }).keyReading(),
    /OPENROUTER_API_KEY is not set/,
  );
  assert.equal(none.sent.length, 0);
});

/** The fields a key-budget reading uses, and any others the case needs. */
function keyData(limit: number | null, reset: string | null, more: Record<string, unknown> = {}) {
  return {
    limit,
    limit_remaining: limit === null ? null : limit - 1.5,
    limit_reset: reset,
    usage: 1.5,
    ...more,
  };
}

test("a key-budget is verified against the budget that bounds the key, its period in any case, and each difference is named", async () => {
  const check = async (
    key: [number | null, string | null],
    period?: string,
    more: Record<string, unknown> = {},
  ) => {
    const f = fake({ "GET /key": [json({ data: keyData(...key, more) })] });
    const p = new OpenRouterProvider({
      apiKey: KEY,
      fetch: f.impl,
      billing: {
        ...BILLING,
        limit: { kind: "key-budget", usd: 20, ...(period !== undefined && { period }) },
      },
    });
    return checkLimit(p.billing);
  };
  const ok = await check([20, "monthly"], "monthly");
  assert.deepEqual([ok.verified, ok.mismatch], [true, false]);
  assert.deepEqual(ok.reading?.keyLimit, {
    usd: 20,
    period: "monthly",
    usedUsd: 1.5,
    remainingUsd: 18.5,
  });
  assert.equal((await check([20, null])).verified, true, "no period declared: never resets");
  assert.equal((await check([20, "Monthly"], "monthly")).verified, true, "period in any case");
  // A guardrail's or workspace's budget that blocks the key first is the bound, named.
  const budget = (usd: number, reset: string, scope = "workspace") => ({
    effective_budget: {
      scope,
      limit_usd: usd,
      spend_usd: 2,
      remaining_usd: usd - 2,
      reset_interval: reset,
    },
  });
  const scoped = await check([20, "monthly"], "monthly", budget(20, "monthly"));
  assert.deepEqual([scoped.verified, scoped.reading?.keyLimit?.scope], [true, "workspace"]);
  assert.match(scoped.note ?? "", /bounded first by the key's workspace budget/);
  const tighter = await check([20, "monthly"], "monthly", budget(5, "daily", "api_key"));
  assert.deepEqual([tighter.verified, tighter.mismatch], [false, true]);
  assert.match(tighter.note ?? "", /api_key budget is \$5\.00.*resets daily/);
  assert.equal(
    (await check([20, "monthly"], "monthly", budget(5, "daily", "key_limit"))).verified,
    true,
  );
  // BYOK spend the bound does not count lets the key spend past it.
  const byok = await check([20, "monthly"], "monthly", {
    byok_usage: 3,
    include_byok_in_limit: false,
  });
  assert.deepEqual([byok.verified, byok.mismatch], [false, true]);
  assert.match(byok.note ?? "", /BYOK/);
  const counted = { byok_usage: 3, include_byok_in_limit: true };
  assert.equal((await check([20, "monthly"], "monthly", counted)).verified, true);
  // A different amount, a different period, and a key with no limit: each a named mismatch.
  for (const [key, period] of [
    [[25, "monthly"], "monthly"],
    [[20, "weekly"], "monthly"],
    [[20, "monthly"], undefined],
    [[null, null], "monthly"],
  ] as const) {
    const r = await check([...key], period);
    assert.deepEqual([r.verified, r.mismatch, typeof r.note], [false, true, "string"], `${key}`);
  }
});

test("a BYOK call costs OpenRouter's fee plus the upstream charge, in its answer and its generation record", async () => {
  const f = fake({
    "POST /decisions": [
      json({
        id: "gen-b-1",
        answers: { answer: { type: "noul", noul: 0.2, confidence: 0.9 } },
        usage: { cost: 0.0001, is_byok: true, cost_details: { upstream_inference_cost: 0.002 } },
      }),
    ],
    "GET /generation": [
      json({ data: { total_cost: 0.0001, is_byok: true, upstream_inference_cost: 0.002 } }),
      json({ data: { total_cost: 0.0001, is_byok: true } }),
    ],
  });
  const p = provider(f.impl);
  const question = { type: "boolean" as const, instructions: "One fox?", whenTrue: "one fox" };
  const request = { model: "perplexity/pplx-decider-v1.2", prompt: "x", images: [], question };
  const decided = await p.decide(request);
  assert.equal(decided.costUsd, 0.0021);
  assert.equal(await p.generationCost("gen-b-1"), 0.0021);
  assert.equal(await p.generationCost("gen-b-1"), undefined, "upstream not recorded yet");
});

test("HTTP 402 is a quota refusal; another error keeps its status and OpenRouter's message", async () => {
  const f = fake({
    "POST /audio/speech": [
      json({ error: { code: 402, message: "Insufficient credits" } }, 402),
      json({ error: { code: 400, message: "Supported: mp3, pcm" } }, 400),
    ],
  });
  const p = provider(f.impl);
  const request = { model: "bytedance-seed/seed-audio-1-0", prompt: "x" };
  await assert.rejects(p.generateAudio(request), ProviderQuotaError);
  const error = await p.generateAudio(request).catch((e: unknown) => e);
  assert.ok(error instanceof ProviderError);
  assert.equal(error.status, 400);
  assert.match(error.message, /Supported: mp3, pcm/);
});

test("doctor --providers openrouter names its sign-up and key pages and whether the key is seen", async () => {
  const doctor = await cli(["doctor", "--providers", "openrouter", "--offline", "--json"], {
    env: { OPENROUTER_API_KEY: KEY },
  });
  const keys = (JSON.parse(doctor.stdout) as { keys: Array<Record<string, unknown>> }).keys;
  const mine = keys.find((k) => k["provider"] === "openrouter");
  assert.deepEqual(
    [mine?.["keyEnv"], mine?.["keySeen"], mine?.["signUpUrl"], mine?.["keyUrl"]],
    [
      "OPENROUTER_API_KEY",
      true,
      openrouterAdapter.account!.signUpUrl,
      openrouterAdapter.account!.keyUrl,
    ],
  );
  assert.doesNotMatch(doctor.stdout, new RegExp(KEY));
});
