import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { CreditsReport } from "../../src/library/credits.ts";
import { cli } from "../../src/testing/cli.ts";
import { recordedRoutes } from "../fixtures/recorded-routes.ts";

for (const [operation, model] of [
  ["icons:still", "openai/gpt-image-2.6-sunburst"],
  ["tiles:texture", "openai/texture"],
  ["tiles:seams", "openai/seams:v2"],
] as const) {
  test(`disclosure reads stored ${operation} calls`, async () => {
    const route = `vercel-ai-gateway:${operation}:${model}`;
    const { summary } = await recordedRoutes(route, [{ route, operation, model }]);
    assert.deepEqual(summary.vendors, [{ name: "openai", assets: 1 }]);
    assert.deepEqual(summary.providers, [{ name: "vercel-ai-gateway", assets: 1 }]);
  });
}

test("disclosure and rebuilt credits keep the full provider id", async () => {
  const route = "studio:west:still:openai/image:v2";
  const { summary, dir, root } = await recordedRoutes(route, [
    { route, operation: "still", model: "openai/image:v2" },
  ]);
  const result = await cli(["library", "rebuild", "--target", dir, "--json"]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const report: CreditsReport = JSON.parse(readFileSync(join(root, "credits.report.json"), "utf8"));
  assert.equal(report.assets.find((a) => a.asset === "lantern")?.provider, "studio:west");
  assert.deepEqual(summary.providers, [{ name: "studio:west", assets: 1 }]);
  assert.deepEqual(summary.vendors, [{ name: "openai", assets: 1 }]);
});
