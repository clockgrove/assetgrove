import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderError } from "../../src/errors.ts";
import { ElevenLabsProvider } from "../../src/gateway/elevenlabs.ts";

const MODEL = "eleven_text_to_sound_v2";
const KEY = "synthetic-key-not-real";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A subscription body with every field the SDK's response check requires. */
function subscription(tier = "pro"): Record<string, unknown> {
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

/** A fake fetch that records each request and answers subscription and sound-generation calls. */
function script(options: { tier?: string; sound?: () => Response }): {
  seen: URL[];
  fetch: typeof fetch;
} {
  const seen: URL[] = [];
  const fake = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    seen.push(url);
    if (url.pathname === "/v1/user/subscription") return json(200, subscription(options.tier));
    if (url.pathname === "/v1/sound-generation") {
      return options.sound?.() ?? assert.fail("unexpected generation");
    }
    return json(404, { detail: { status: "not_found" } });
  };
  return { seen, fetch: fake as typeof fetch };
}

function provider(fetchImpl: typeof fetch) {
  return new ElevenLabsProvider({ apiKey: KEY, fetch: fetchImpl });
}

const sounds = (seen: URL[]) => seen.filter((s) => s.pathname === "/v1/sound-generation");

test("the free tier is refused by checkAccount and by generateAudio before the paid request", async () => {
  const { seen, fetch } = script({ tier: "free" });
  const p = provider(fetch);
  const reading = await p.checkAccount();
  assert.equal(reading.plan, "free");
  assert.equal(reading.source, "elevenlabs subscription");
  assert.ok(reading.refused);
  await assert.rejects(p.generateAudio({ model: MODEL, prompt: "p" }), ProviderError);
  assert.equal(sounds(seen).length, 0);
});

test("44100 needs Pro, 22050 does not, on a Creator account", async () => {
  const { seen, fetch } = script({ tier: "creator" });
  const p = provider(fetch);
  const route = (sampleRate: number) => ({
    operation: "audio",
    model: MODEL,
    providerOptions: { elevenlabs: { sampleRate } },
  });
  const high = await p.checkAccount(route(44100));
  assert.ok(high.refused);
  assert.equal((await p.checkAccount(route(22050))).refused, undefined);
  assert.equal((await p.checkAccount()).refused, undefined);
  await assert.rejects(p.generateAudio({ model: MODEL, prompt: "p" }), ProviderError);
  assert.equal(sounds(seen).length, 0);
});

test("estimate is the per-minute rate, 30 seconds without a duration", () => {
  const p = provider(script({}).fetch);
  assert.ok(
    Math.abs(p.estimate({ model: MODEL, prompt: "p", durationS: 10 }, "audio") - 0.02) < 1e-12,
  );
  assert.ok(Math.abs(p.estimate({ model: MODEL, prompt: "p" }, "audio") - 0.06) < 1e-12);
  assert.throws(
    () => p.estimate({ model: MODEL, prompt: "p", durationS: 0.4 }, "audio"),
    ProviderError,
  );
  assert.throws(
    () => p.estimate({ model: MODEL, prompt: "p", durationS: 31 }, "audio"),
    ProviderError,
  );
});

test("the SDK does not retry a failed paid call", async () => {
  const { seen, fetch } = script({ sound: () => json(500, { detail: { status: "boom" } }) });
  await assert.rejects(
    provider(fetch).generateAudio({ model: MODEL, prompt: "p" }),
    (error: unknown) => error instanceof ProviderError && error.status === 500,
  );
  assert.equal(sounds(seen).length, 1);
});
