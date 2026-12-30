import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderError } from "../../src/errors.ts";
import { StabilityProvider } from "../../src/gateway/stability.ts";

const KEY = "sk-stability-secret-123";
const BASE = "https://stability.test";

function provider(fetch: typeof globalThis.fetch) {
  return new StabilityProvider({ apiKey: KEY, baseUrl: BASE, fetch });
}

test("estimate is 8 x the rate and refuses an out-of-range duration", () => {
  const p = provider(async () => assert.fail());
  assert.equal(
    p.estimate({ model: "stable-audio-2.5", prompt: "x", durationS: 190 }, "audio"),
    0.08,
  );
  assert.equal(
    p.estimate({ model: "stable-audio-3.0", prompt: "x", durationS: 380 }, "audio"),
    0.08,
  );
  assert.throws(
    () => p.estimate({ model: "stable-audio-2.5", prompt: "x", durationS: 191 }, "audio"),
    ProviderError,
  );
  assert.throws(
    () => p.estimate({ model: "stable-audio-3.0", prompt: "x", durationS: 0.5 }, "audio"),
    ProviderError,
  );
});

test("an error body becomes a ProviderError with status and code, echoing only errors", async () => {
  const p = provider(async () =>
    Response.json(
      { name: "invalid_parameters", errors: ["duration is too long"], secret: "do-not-echo" },
      { status: 400 },
    ),
  );
  await assert.rejects(
    p.generateAudio({ model: "stable-audio-2.5", prompt: "x" }),
    (error: Error) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.status, 400);
      assert.equal(error.providerCode, "invalid_parameters");
      assert.ok(!error.message.includes("do-not-echo"));
      assert.ok(!error.message.includes(KEY));
      return true;
    },
  );
});

test("the balance reads credits and prices them", async () => {
  const p = provider(async () => Response.json({ credits: 250 }));
  assert.deepEqual(await p.billing.readLimit!(), {
    balance: 250,
    unit: "credits",
    balanceUsd: 2.5,
    source: "stability balance",
  });
});
