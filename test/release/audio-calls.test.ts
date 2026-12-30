import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { CORE_ADAPTERS } from "../../src/providers/adapter.ts";
import { ProviderSet } from "../../src/providers/set.ts";
import { grantOf } from "../../src/license.ts";
import { Journal, withRunScope } from "../../src/runs/journal.ts";
import type { Clearance } from "../../src/runs/journal.ts";
import { resolveRoute, RouteUnavailableError } from "../../src/routes.ts";
import type { RouteProvider } from "../../src/routes.ts";
import { toneWav } from "../fixtures/wav.ts";

const WAV = toneWav({ length: 64 });
const LIMIT = { kind: "prepaid", usd: 100 };

/** A scripted provider set: the scripted stand-in serves core's `audio` route (Stable Audio 2.5). */
function scripted(audio: () => Record<string, unknown>, settings: Record<string, unknown> = {}) {
  const script = {
    image: () => {
      throw new Error("no image call expected");
    },
    vision: () => {
      throw new Error("no vision call expected");
    },
    audio,
  };
  const provider = ProviderSet.fromSettings(
    {
      providers: { scripted: { limit: LIMIT } },
      roles: {},
      routes: {},
      path: "settings.json",
      ...settings,
    } as never,
    { script: script as never },
  );
  return new Caller({ provider, budget: new Budget(5), routes: provider.routes });
}

const wav = () => ({ audio: { mediaType: "audio/wav", bytes: WAV } });

test("each call records its route's terms, the account's plan and the developer's declared training opt-out", async () => {
  const caller = scripted(() => ({ ...wav(), plan: "pro" }), {
    roles: {
      audio: {
        provider: "scripted",
        model: "stable-audio-2.5",
        trainingOptOut: { optedOut: true, since: "2026-11-20" },
      },
    },
  });
  await caller.audio("audio", "a footstep on gravel", { parameters: { durationS: 1 } });
  const [record] = caller.records;
  assert.equal(record!.providerTermsAsOf, "2026-11-18");
  assert.equal(record!.outputGrant?.plan, "pro");
  assert.equal(record!.outputGrant?.license, "LicenseRef-stability-api");
  assert.deepEqual(record!.trainingOptOut, {
    optedOut: true,
    since: "2026-11-20",
    source: "declared by the developer",
  });
  assert.equal(record!.costUsd, 0.08);

  const undeclared = scripted(wav);
  await undeclared.audio("audio", "a footstep on gravel");
  assert.equal(undeclared.records[0]!.trainingOptOut, undefined, "never assumed");
  assert.equal(undeclared.records[0]!.outputGrant?.plan, "api");
});

const adapter = (id: string) => CORE_ADAPTERS.find((a) => a.id === id)!;

function routeProviders(...ids: [string, string][]): RouteProvider[] {
  return ids.map(([id, adapterId]) => ({ id, adapter: adapter(adapterId), settings: {} }));
}

test("audio routes refuse models and grants unsuitable for commercial distribution", () => {
  const providers = routeProviders(
    ["host", "openai-compatible"],
    ["gateway", "vercel-ai-gateway"],
    ["elevenlabs", "elevenlabs"],
  );
  // A missing audio capability would throw the same error as a rights refusal.
  for (const provider of providers) {
    provider.adapter = { ...provider.adapter, capabilities: ["audio"] };
  }
  const resolve = (provider: string, model: string, license?: string) =>
    resolveRoute(
      {
        roles: {
          audio: {
            provider,
            model,
            estimatedCostUsd: 1,
            outputGrant: license ? { license } : undefined,
          },
        },
        routes: {},
      } as never,
      "audio",
      providers,
    );
  for (const { id } of providers) assert.equal(resolve(id, "sound-effects").model, "sound-effects");

  for (const [provider, model, license] of [
    ["host", "facebook/musicgen-large"],
    ["host", "sound-effects", "CC-BY-NC-4.0"],
    ["host", "stabilityai/stable-audio-open-1.0"],
    ["gateway", "elevenlabs/eleven_text_to_sound_v3"],
    ["elevenlabs", "music_v1"],
    ["host", "eleven_music"],
    ["host", "suno/v4"],
  ] as const) {
    assert.throws(() => resolve(provider, model, license), RouteUnavailableError, model);
  }
});

test("Stable Audio 3.0, named in settings, takes its own terms, grant and estimate", () => {
  const providers = routeProviders(["stability", "stability"]);
  const byDefault = resolveRoute({ roles: {}, routes: {} } as never, "audio", providers);
  assert.equal(byDefault.model, "stable-audio-2.5");
  const route = resolveRoute(
    { roles: { audio: { provider: "stability", model: "stable-audio-3.0" } }, routes: {} } as never,
    "audio",
    providers,
  );
  assert.equal(route.model, "stable-audio-3.0");
  assert.equal(route.estimatedCostUsd, 0.08);
  assert.equal(route.supportsSeed, true);
  assert.equal(route.outputGrant?.license, "LicenseRef-stability-api");
  // A kind's own audio operation takes the role's default.
  const kindOperation = resolveRoute({ roles: {}, routes: {} } as never, "fx:sfx", providers, {
    "fx:sfx": "audio",
  });
  assert.equal(kindOperation.model, "stable-audio-2.5");
});

// --- The real adapters, made by core from settings, over scripted HTTP ---

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

interface Seen {
  url: URL;
  method: string;
  body: string;
}

/** ElevenLabs' subscription answer, every field the SDK checks. */
function subscription(tier: string): Record<string, unknown> {
  return {
    tier,
    character_count: 0,
    character_limit: 100000,
    max_credit_limit_extension: 0,
    can_extend_character_limit: false,
    allowed_to_extend_character_limit: false,
    voice_slots_used: 0,
    professional_voice_slots_used: 0,
    professional_voice_slots_used_in_workspace: 0,
    voice_limit: 10,
    voice_add_edit_counter: 0,
    professional_voice_limit: 1,
    can_extend_voice_limit: false,
    can_use_instant_voice_cloning: true,
    can_use_professional_voice_cloning: false,
    current_overage: { amount: "0", currency: "usd" },
    status: "active",
    open_invoices: [],
    has_open_invoices: false,
  };
}

/** Replaces the global fetch the guarded fetch reaches, answering the vendors' endpoints. */
function vendor(tier: string): Seen[] {
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    seen.push({ url, method: request.method, body: await request.text() });
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    if (url.pathname === "/v1/user/subscription") return json(subscription(tier));
    if (url.pathname === "/v1/sound-generation")
      return new Response(WAV, {
        headers: { "content-type": "audio/wav", "request-id": "el-req-1" },
      });
    if (url.pathname === "/v2beta/audio/stable-audio-2/text-to-audio")
      return new Response(WAV, { headers: { "content-type": "audio/wav", seed: "11" } });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return seen;
}

const env = { ELEVENLABS_API_KEY: "test-key-el", STABILITY_API_KEY: "test-key-st" };

function audioSet(providers: Record<string, unknown>, roles: Record<string, unknown> = {}) {
  return ProviderSet.fromSettings(
    { providers, roles, routes: {}, path: "settings.json" } as never,
    { env },
  );
}

async function paid<T>(body: () => Promise<T>): Promise<T> {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "audio-calls-")));
  const clearance = { digest: "d", record: {} } as unknown as Clearance;
  return withRunScope({ journal: new Journal(dir, "run-1"), clearance }, body);
}

test("ElevenLabs, made from settings, calls through the guarded fetch, reserves the per-minute rate and records its tier and terms", async () => {
  const seen = vendor("pro");
  const set = audioSet({ elevenlabs: { limit: LIMIT } });
  const budget = new Budget(5);
  const caller = new Caller({ provider: set, budget, routes: set.routes });
  const audio = await paid(() =>
    caller.audio("audio", "a glass shatters", {
      parameters: { durationS: 10, promptInfluence: 0.5, seed: 3 },
    }),
  );
  assert.deepEqual(audio.bytes, WAV);
  const generation = seen.find((s) => s.url.pathname === "/v1/sound-generation")!;
  assert.equal(generation.url.host, "api.elevenlabs.io");
  assert.equal(generation.url.searchParams.get("output_format"), "wav_44100");
  const body = JSON.parse(generation.body) as Record<string, unknown>;
  assert.equal(body["model_id"], "eleven_text_to_sound_v3");
  assert.equal(body["duration_seconds"], 10);
  assert.equal(body["prompt_influence"], 0.5);
  assert.equal(body["seed"], undefined, "the route has no seed");
  const [record] = caller.records;
  assert.ok(Math.abs(record!.costUsd! - (0.12 * 10) / 60) < 1e-12);
  assert.equal(record!.requestId, "el-req-1");
  assert.equal(record!.outputGrant?.plan, "pro");
  assert.equal(record!.outputGrant?.exclusive, false);
  assert.equal(
    grantOf(caller.records)?.exclusive,
    false,
    "the asset's own grant says non-exclusive",
  );
  assert.equal(record!.seed, undefined);
});

test("Stability, made from settings, is priced at 8 credits through usdPerCredit and refuses an estimate above the route ceiling", async () => {
  const seen = vendor("pro");
  // A credit priced above the published $0.01 puts the call above its route's estimate: refused.
  const dear = audioSet({ stability: { limit: LIMIT, usdPerCredit: 0.02 } });
  const refused = new Caller({ provider: dear, budget: new Budget(5), routes: dear.routes });
  await assert.rejects(() => paid(() => refused.audio("audio", "thunder")), {
    name: "EstimateAboveCeilingError",
  });
  assert.equal(seen.length, 0);
  const set = audioSet({ stability: { limit: LIMIT, usdPerCredit: 0.005 } });
  const caller = new Caller({ provider: set, budget: new Budget(5), routes: set.routes });

  await paid(() => caller.audio("audio", "thunder", { parameters: { durationS: 2, seed: 11 } }));
  const [record] = caller.records;
  assert.equal(record!.costUsd, 0.04);
  assert.equal(record!.costSource, "provider");
  assert.equal(record!.seed, 11);
});

test("Stable Audio 3.0 through core: a rate-limited poll keeps the job journaled and a resumed run collects it without a second submit", async () => {
  const seen: Seen[] = [];
  let poll = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    seen.push({ url, method: request.method, body: "" });
    if (url.pathname === "/v2beta/audio/stable-audio-3/text-to-audio")
      return new Response(JSON.stringify({ id: "job-3" }), {
        headers: { "content-type": "application/json" },
      });
    if (url.pathname === "/v2beta/results/job-3")
      return poll++ === 0
        ? new Response(JSON.stringify({ name: "rate_limited", errors: ["slow down"] }), {
            status: 429,
            headers: { "content-type": "application/json" },
          })
        : new Response(WAV, { headers: { "content-type": "audio/wav" } });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const set = audioSet(
    { stability: { limit: LIMIT } },
    { audio: { provider: "stability", model: "stable-audio-3.0" } },
  );
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "audio-resume-")));
  const clearance = { digest: "d", record: {} } as unknown as Clearance;
  const run = () => {
    const caller = new Caller({
      provider: set,
      budget: new Budget(5),
      routes: set.routes,
      jobPolling: { firstMs: 0, maxMs: 0, sleep: async () => {} },
    });
    return withRunScope({ journal: new Journal(dir, "run-1"), clearance }, () =>
      caller.audio("audio", "rain on a tin roof", { parameters: { durationS: 2 } }),
    );
  };
  await assert.rejects(run, { name: "JobStoppedError" });
  const posts = () => seen.filter((s) => s.method === "POST").length;
  assert.equal(posts(), 1, "the rate limit settles nothing and submits nothing again");
  const audio = await run();
  assert.deepEqual(audio.bytes, WAV);
  assert.equal(posts(), 1, "the resumed run fetches the stored job without a second submit");
});
