import { stateDir } from "../fixtures/env.ts";
import { Journal, withRunScope } from "../../src/runs/journal.ts";
import { ProviderError } from "../../src/errors.ts";
import { createRaster } from "../../src/image/raster.ts";
import { restoreWriting } from "../../src/puppet/paint.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { VercelGateway } from "../../src/gateway/vercel.ts";
import { defaultRoutes, GATEWAY_MODEL_ROUTES } from "../../src/routes.ts";

test("a content filter refusal is charged once and never retried", async () => {
  const side = createRaster(16, 16);
  side.data.fill(255);
  const gateway = { generationId: "gen-block", cost: 0.01 };
  const language = {
    content: [{ type: "text", text: "refusal" }],
    warnings: [],
    finishReason: { unified: "content-filter", raw: "SAFETY" },
    usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
    providerMetadata: { gateway },
  };
  const replies = [
    language,
    { images: [], isRetryable: false, providerMetadata: { gateway } },
    { images: [], providerMetadata: { gateway, openai: { blocked: true } } },
  ];
  for (const [index, reply] of replies.entries()) {
    const fetch = async () => Response.json(reply);
    const adapter = new VercelGateway({ apiKey: "synthetic", fetch });
    const provider = new ScriptedProvider({
      image: (req) => adapter.generateImage(req),
      vision: () => ({ text: "" }),
    });
    const still =
      GATEWAY_MODEL_ROUTES[
        index ? "openai/gpt-image-2.6-sunburst" : "google/gemini-nano-banana-3"
      ]!;
    const routes = { ...defaultRoutes, still };
    for (const spent of [0.01, 0]) {
      const budget = new Budget(1);
      const caller = new Caller({ provider, budget, routes, replayFailures: true });
      const journal = new Journal(stateDir + index, "writing");
      const paint = async (prompt: string) => {
        try {
          return (await caller.image("still", prompt, [], 42)).bytes;
        } catch (error) {
          assert.ok(error instanceof ProviderError && error.requestId === "gen-block");
          throw error;
        }
      };
      const vision = async () => assert.fail();
      await withRunScope({ journal }, () => restoreWriting(side, [], [], paint, vision));
      assert.equal(provider.calls.length, 1);
      assert.equal(budget.spentUsd, spent);
    }
  }
});
