/**
 * Image calls state every output option and are checked against what came back: one real
 * call per image route that states options, through the product's Caller under the shared budget of
 * test/real/budget.ts. Each call's provenance must hold the asked settings beside what the provider
 * reports and what the image is, with no mismatch, and settle within its own reservation. One
 * deliberately mismatched call (`quality: "auto"`, which OpenAI makes as `low`) must fail the
 * `output-settings` check naming both values. Skips without VERCEL_AI_GATEWAY_API_KEY, and the direct
 * OpenAI adapter's rows without OPENAI_API_KEY;
 * AI_GATEWAY_BASE_URL, when set, is the gateway endpoint (a relay).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { imageOutputRows, outputForecast, type Row } from "../fixtures/image-routes.ts";
import { defaultRoutes, type Routes } from "../../src/routes.ts";
import { realBudget, skipWithout } from "./budget.ts";
import {
  collectOutputMismatches,
  OutputSettingsError,
  outputSettingsReason,
} from "../../src/image-output.ts";

const named = (mismatches: readonly NonNullable<Row["mismatch"]>[] = []) =>
  mismatches.map(({ setting, asked, returned }) => ({ setting, asked, returned }));

for (const row of imageOutputRows) {
  const adapter = row.direct ? "openai" : "vercel-ai-gateway";
  const key = ["VERCEL_AI_GATEWAY_API_KEY", "OPENAI_API_KEY"][row.direct ? 1 : 0]!;
  test(`real image output: ${row.label}`, { skip: skipWithout(key) }, async () => {
    const baseURL = process.env["AI_GATEWAY_BASE_URL"];
    const share = realBudget().shareUsd;
    const limit = { kind: "key-budget", usd: share } as const;
    const rb = realBudget({
      providers: {
        ...(baseURL && { "vercel-ai-gateway": { limit, baseURL } }),
        ...(row.direct && { openai: { limit } }),
      },
    });
    const configured = rb.provider(adapter);
    const route = { ...row.route, provider: configured.id };
    const routes = { ...defaultRoutes, [row.operation]: route } as Routes;
    const what = `real image output ${row.label}`;
    const { caller, budget } = rb.caller(configured, outputForecast(row), what, routes);
    const reserved: number[] = [];
    const reserve = budget.reserve.bind(budget);
    budget.reserve = (amount, ...rest) => (reserved.push(amount), reserve(amount, ...rest));
    const call = () => caller.image(row.operation, row.prompt, row.references, 7);
    if (row.mismatch !== undefined) {
      // Where a flow has no candidate check, the output is refused naming both values.
      const refused = await rb.cleared(what, call).catch((error: unknown) => error);
      assert.ok(refused instanceof OutputSettingsError, `refused: ${String(refused)}`);
      assert.deepEqual(named(refused.mismatches), [row.mismatch]);
      console.log(`${row.label}: ${refused.message}`);
    } else {
      const { mismatches } = await rb.cleared(what, () => collectOutputMismatches(call));
      assert.equal(outputSettingsReason(mismatches), undefined, JSON.stringify(mismatches));
    }
    const record = caller.records[0];
    assert.ok(record?.output, "the call records its output settings");
    const { requested, reported, returned } = record.output;
    console.log(
      `${row.label}: asked ${JSON.stringify(requested)}, reported ${JSON.stringify(reported ?? {})}, returned ${JSON.stringify(returned)}, $${record.costUsd!.toFixed(4)} of $${reserved[0]?.toFixed(4)} reserved`,
    );
    // The edit asks the ratio of its 96x64 input.
    if (row.route.inputShaped) assert.equal(requested.aspectRatio, "3:2");
    // The provider's own report sits beside the asked settings, and agrees on each it reports.
    for (const key of row.reports ?? []) {
      const asked = requested[key as keyof typeof requested];
      assert.ok(asked !== undefined, `${key} is asked`);
      if (row.mismatch?.setting === key) continue;
      assert.equal(reported?.[key as keyof typeof reported], asked, `${key} reported as asked`);
    }
    // Provenance keeps the mismatch with both values.
    if (row.mismatch !== undefined)
      assert.deepEqual(named(record.output.mismatches), [row.mismatch]);
    // Settled at or under the call's own reservation, so the run's cap holds.
    assert.equal(reserved.length, 1);
    assert.ok(record.costUsd! <= reserved[0]!, `cost ${record.costUsd!} within ${reserved[0]}`);
  });
}
