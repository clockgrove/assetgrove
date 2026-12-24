/**
 * The gateway's Gemini image models: one real call per image operation on Nano Banana 3,
 * and one each on Nano Banana 2.1 and Gemini 3 Pro Image, through the product's Caller under the
 * shared budget of test/real/budget.ts. Each call must produce a candidate. Each also measures
 * whether the gateway honours the options sent: the output's aspect ratio and size tier, and on
 * one `still` row a transparent background asked for through the route's `providerOptions`. Each
 * call settles at or under its own reservation and records its reported token counts.
 * Skips without VERCEL_AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint (a relay).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "../../src/image/raster.ts";
import { defaultRoutes, type Routes } from "../../src/routes.ts";
import { geminiRows } from "../fixtures/gemini-rows.ts";
import { realBudget, skipWithout } from "./budget.ts";

for (const { row, route: plan, imageSize, sent } of geminiRows) {
  test(`real gemini image: ${row.model} ${row.operation}${row.label ? ` (${row.label})` : ""}`, {
    skip: skipWithout("VERCEL_AI_GATEWAY_API_KEY"),
  }, async () => {
    const baseURL = process.env["AI_GATEWAY_BASE_URL"];
    const share = realBudget().shareUsd;
    const rb = realBudget({
      ...(baseURL && {
        providers: { "vercel-ai-gateway": { limit: { kind: "key-budget", usd: share }, baseURL } },
      }),
    });
    const configured = rb.provider("vercel-ai-gateway");
    const route = { ...plan, provider: configured.id };
    const routes = { ...defaultRoutes, [row.operation]: route } as Routes;
    const what = `real gemini image ${row.model} ${row.operation}`;
    const { caller, budget } = rb.caller(configured, route.estimatedCostUsd, what, routes);
    const reserved: number[] = [];
    const reserve = budget.reserve.bind(budget);
    budget.reserve = (amount, ...rest) => (reserved.push(amount), reserve(amount, ...rest));
    const image = await rb.cleared(what, () =>
      caller.image(row.operation, row.prompt, row.references ?? [], 7),
    );
    const raster = decodeImage(image.bytes);
    const record = caller.records[0];
    assert.ok(record);
    assert.equal(record.requestIdSource, "provider");
    assert.equal(record.costSource, "provider");
    // Settled at or under the call's own reservation, so it leaves no spend hold.
    assert.equal(reserved.length, 1);
    assert.ok(record.costUsd! <= reserved[0]!, `cost ${record.costUsd!} within ${reserved[0]}`);
    if (row.operation === "sheet")
      for (const term of ["input", "output", "reasoning"] as const)
        assert.equal(typeof record.tokens?.[term], "number", `${term} tokens recorded`);
    assert.equal(record.seed, undefined, "no seed is sent");
    const transparent =
      raster.data.filter((v, i) => i % 4 === 3 && v < 255).length / (raster.data.length / 4);
    console.log(
      `${row.model} ${row.operation}: sent ${JSON.stringify(sent.settings)}, got ${image.mediaType} ${raster.width}x${raster.height}, ${(transparent * 100).toFixed(1)}% transparent, $${record.costUsd!.toFixed(4)} of $${reserved[0]?.toFixed(4)} reserved, tokens ${JSON.stringify(record.tokens)}`,
    );
    if (row.size !== undefined) {
      const [w, h] = row.size.split("x").map(Number) as [number, number];
      const ratio = raster.width / raster.height;
      assert.ok(Math.abs(ratio / (w / h) - 1) < 0.05, `aspect ratio ${ratio} honoured`);
      const edge = route.imageModel.sizeTiers.find((t) => t.tier === imageSize)?.edgePx ?? 0;
      const area = raster.width * raster.height;
      assert.ok(
        area <= edge ** 2 * 1.1 && area > (edge / 2) ** 2,
        `size tier ${imageSize} honoured`,
      );
    }
    if (row.providerOptions !== undefined) assert.ok(transparent > 0.1, "transparent background");
  });
}
