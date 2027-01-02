import "../fixtures/env.ts";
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
          return Response.json({ result: { id, usage: { cost }, image } });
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
    const provider = new ScriptedProvider({
      image: (req) => adapter.generateImage(req),
      vision: () => ({ text: "" }),
    });
    const still =
      gateway === "cloudflare"
        ? CLOUDFLARE_MODEL_ROUTES["google/nano-banana-3"]!
        : GATEWAY_MODEL_ROUTES["google/gemini-nano-banana-3"]!;
    const budget = new Budget(2);
    const plannedCalls = new Map([["still", 1]]);
    const caller = new Caller({
      provider,
      budget,
      routes: { ...defaultRoutes, still },
      plannedCalls,
    });
    const made = await caller.image("still", "fern", [], 42);
    assert.equal(Buffer.from(made.bytes).toString("base64"), data);
    assert.equal(calls, 2);
    assert.deepEqual(
      caller.records.map((r) => [r.requestId, r.costUsd, r.output?.returned.outputFormat]),
      [
        ["gen-1", 0.01, "none"],
        ["gen-2", 0.02, "png"],
      ],
    );
    assert.equal(budget.spentUsd, 0.03);
    assert.deepEqual(provider.calls[0], provider.calls[1]);
  }
});
