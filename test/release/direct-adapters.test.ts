import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderError } from "../../src/errors.ts";
import { createProvider } from "../../src/providers/adapter.ts";
import {
  ANTHROPIC_DEFAULT_ROUTES,
  defaultRoutes,
  OPENAI_DEFAULT_ROUTES,
} from "../../src/routes.ts";

test("anthropic and openai are paid, declared only, on their fixed host even with *_BASE_URL set, and a missing key fails naming its variable before any call", async () => {
  const saved = { a: process.env["ANTHROPIC_BASE_URL"], o: process.env["OPENAI_BASE_URL"] };
  process.env["ANTHROPIC_BASE_URL"] = "http://127.0.0.1:9/anthropic";
  process.env["OPENAI_BASE_URL"] = "http://127.0.0.1:9/openai";
  try {
    for (const [id, host, keyEnv] of [
      ["anthropic", "api.anthropic.com", "ANTHROPIC_API_KEY"],
      ["openai", "api.openai.com", "OPENAI_API_KEY"],
    ] as const) {
      const keyed = createProvider(
        id,
        { limit: { kind: "key-budget", usd: 5 } },
        {
          env: { [keyEnv]: "direct-test-key-0123456789" },
        },
      );
      assert.equal(keyed.keyPresent, true);
      assert.equal(keyed.keyEnv, keyEnv);
      assert.deepEqual(keyed.provider.billing.hosts, [host]);
      assert.equal(keyed.provider.billing.paid, true);
      assert.equal(keyed.provider.billing.adapter, id);
      assert.equal(keyed.provider.billing.settle, "declared");
      assert.equal(keyed.provider.billing.reconcile, "unavailable");
      assert.equal(keyed.provider.billing.readLimit, undefined, "declared only");

      const { provider } = createProvider(id, {}, { env: {} });
      await assert.rejects(
        provider.analyzeImages({ model: "m", prompt: "hello", images: [] }),
        (error: Error) =>
          error instanceof ProviderError && error.message.includes(`${keyEnv} is not set`),
      );
    }
  } finally {
    for (const [name, value] of [
      ["ANTHROPIC_BASE_URL", saved.a],
      ["OPENAI_BASE_URL", saved.o],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("each direct route carries its own model's estimate, not another model's", () => {
  // Sunburst at high is bounded at its worst case: 0.30576 at 1024x1024, 0.33576 for a
  // 1536x1024 sheet; an edit on it is the same model at the still size.
  assert.equal(OPENAI_DEFAULT_ROUTES["still"]!.estimatedCostUsd, 0.30576);
  assert.equal(OPENAI_DEFAULT_ROUTES["edit"]!.estimatedCostUsd, 0.30576);
  assert.equal(OPENAI_DEFAULT_ROUTES["lookdev"]!.estimatedCostUsd, 0.30576);
  assert.equal(OPENAI_DEFAULT_ROUTES["sheet"]!.estimatedCostUsd, 0.33576);
  assert.equal(OPENAI_DEFAULT_ROUTES["identity"]!.estimatedCostUsd, 0.02);
  assert.equal(OPENAI_DEFAULT_ROUTES["compiler"]!.estimatedCostUsd, 0.02);
  assert.equal(ANTHROPIC_DEFAULT_ROUTES["identity-cast"]!.estimatedCostUsd, 0.1);
  assert.equal(ANTHROPIC_DEFAULT_ROUTES["identity"]!.estimatedCostUsd, 0.01);
  for (const routes of [OPENAI_DEFAULT_ROUTES, ANTHROPIC_DEFAULT_ROUTES])
    for (const [operation, route] of Object.entries(routes)) {
      const gateway = defaultRoutes[operation]!;
      if (gateway.model.endsWith(`/${route.model}`))
        assert.ok(route.estimatedCostUsd >= gateway.estimatedCostUsd, operation);
    }
});
