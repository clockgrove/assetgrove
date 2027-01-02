import { cleared, stateDir } from "../fixtures/env.ts";
import { currentRunScope, Journal, withRunScope } from "../../src/runs/journal.ts";
import { SpendLedger } from "../../src/spend.ts";
import { loadSettings } from "../../src/settings.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { CloudflareProvider, CLOUDFLARE_MODEL_ROUTES } from "../../src/gateway/cloudflare.ts";
import { OpenRouterProvider } from "../../src/gateway/openrouter.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { VercelGateway } from "../../src/gateway/vercel.ts";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { defaultRoutes, GATEWAY_MODEL_ROUTES } from "../../src/routes.ts";

test("each gateway retries an empty picture once and records both receipts", async () => {
  const data = Buffer.from(encodePng(createRaster(4, 4))).toString("base64");
  const ledger = SpendLedger.fromSettings(loadSettings());
  for (const gateway of ["vercel", "openrouter", "cloudflare"]) {
    let calls = 0;
    const options = {
      apiKey: "synthetic",
      accountId: "example",
      fetch: async () => {
        const empty = ++calls === 1;
        const id = "gen-" + calls;
        const cost = calls / 100;
        if (gateway === "openrouter")
          return Response.json({ id, usage: { cost }, data: empty ? [] : [{ b64_json: data }] });
        if (gateway === "cloudflare") {
          const image = empty ? undefined : "data:image/png;base64," + data;
          const usage = empty ? { input_tokens: 10, output_tokens: 300 } : { cost };
          return Response.json({ result: { id, usage, image } });
        }
        const reason = empty ? "length" : "stop";
        return Response.json({
          content: empty
            ? [{ type: "text", text: "" }]
            : [{ type: "file", mediaType: "image/png", data: { type: "data", data } }],
          finishReason: { unified: reason, raw: reason },
          warnings: [],
          usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
          providerMetadata: { gateway: { generationId: id, cost } },
        });
      },
    };
    const adapter =
      gateway === "vercel"
        ? new VercelGateway(options)
        : gateway === "openrouter"
          ? new OpenRouterProvider(options)
          : new CloudflareProvider(options);
    const provider = new ScriptedProvider(
      { paid: true, image: (req) => adapter.generateImage(req), vision: () => ({ text: "" }) },
      { limit: { kind: "prepaid", usd: 2 } },
    );
    const still =
      gateway === "cloudflare"
        ? CLOUDFLARE_MODEL_ROUTES["google/nano-banana-3"]!
        : GATEWAY_MODEL_ROUTES["google/gemini-nano-banana-3"]!;
    const routes = { ...defaultRoutes, still };
    const run = async () => {
      const budget = new Budget(2, ledger);
      const plannedCalls = new Map([["still", 1]]);
      const caller = new Caller({ provider, budget, routes, plannedCalls });
      const made = await caller.image("still", "fern", [], 42);
      assert.equal(Buffer.from(made.bytes).toString("base64"), data);
      assert.equal(calls, 2);
      const firstCost = gateway === "cloudflare" ? 0.033615 : 0.01;
      assert.deepEqual(
        caller.records.map((r) => [r.requestId, r.costUsd, r.output?.returned.outputFormat]),
        [
          ["gen-1", firstCost, "none"],
          ["gen-2", 0.02, "png"],
        ],
      );
      assert.equal(budget.spentUsd, firstCost + 0.02);
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const journal = new Journal(stateDir + gateway, gateway);
      await cleared(() => withRunScope({ ...currentRunScope(), journal }, run));
    }
    assert.deepEqual(provider.calls[0], provider.calls[1]);
  }
});
