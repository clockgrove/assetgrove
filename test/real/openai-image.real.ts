import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "../../src/image/raster.ts";
import { OPENAI_IMAGE_PRICES } from "../../src/openai-image.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { viaSettings } from "../fixtures/image-routes.ts";
import { realBudget, skipWithout } from "./budget.ts";

for (const name of OPENAI_IMAGE_PRICES.keys()) {
  test(`real OpenAI cut-out still: ${name}`, {
    skip: skipWithout("VERCEL_AI_GATEWAY_API_KEY"),
  }, async () => {
    const baseURL = process.env["AI_GATEWAY_BASE_URL"];
    const limit = { kind: "key-budget" as const, usd: realBudget().shareUsd };
    const rb = realBudget(
      baseURL ? { providers: { "vercel-ai-gateway": { limit, baseURL } } } : {},
    );
    const provider = rb.provider("vercel-ai-gateway");
    const still = { ...viaSettings("still", { model: "openai/" + name }), provider: provider.id };
    const what = "cut-out still " + name;
    const { caller } = rb.caller(provider, still.estimatedCostUsd, what, {
      ...defaultRoutes,
      still,
    });
    const image = await rb.cleared(what, () =>
      caller.image("still", "A wooden stool isolated on a transparent background", [], undefined, {
        transparent: true,
      }),
    );
    const { data } = decodeImage(image.bytes);
    assert.ok(data.some((v, i) => i % 4 === 3 && v === 0));
    assert.ok(data.some((v, i) => i % 4 === 3 && v === 255));
  });
}
