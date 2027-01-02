import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ProviderError } from "../../src/errors.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { VercelGateway } from "../../src/gateway/vercel.ts";
import { defaultRoutes, GATEWAY_MODEL_ROUTES } from "../../src/routes.ts";

test("a content filter refusal is charged once and never retried", async () => {
  const gateway = new VercelGateway({
    apiKey: "synthetic",
    fetch: async () =>
      Response.json({
        content: [{ type: "text", text: "refusal" }],
        warnings: [],
        finishReason: { unified: "content-filter", raw: "SAFETY" },
        usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
        providerMetadata: { gateway: { generationId: "gen-block", cost: 0.01 } },
      }),
  });
  const provider = new ScriptedProvider({
    image: (req) => gateway.generateImage(req),
    vision: () => ({ text: "" }),
  });
  const still = GATEWAY_MODEL_ROUTES["google/gemini-nano-banana-3"]!;
  const budget = new Budget(1);
  const caller = new Caller({ provider, budget, routes: { ...defaultRoutes, still } });
  await assert.rejects(
    caller.image("still", "fern", [], 42),
    (e) => e instanceof ProviderError && e.requestId === "gen-block",
  );
  assert.equal(provider.calls.length, 1);
  assert.equal(budget.spentUsd, 0.01);
});
