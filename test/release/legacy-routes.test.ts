import assert from "node:assert/strict";
import { test } from "node:test";
import { recordedRoutes } from "../fixtures/recorded-routes.ts";

test("ordinary calls count each provider and vendor once per asset", async () => {
  const route = "vercel-ai-gateway:still:openai/image";
  const call = { route, operation: "still", model: "openai/image" };
  const { summary } = await recordedRoutes(route, [call, call]);
  assert.deepEqual(summary.providers, [{ name: "vercel-ai-gateway", assets: 1 }]);
  assert.deepEqual(summary.vendors, [{ name: "openai", assets: 1 }]);
});

for (const calls of [[], [null, { route: 42 }, { route: "broken" }]]) {
  test(`disclosure counts assets with ${calls.length ? "unreadable" : "no"} calls`, async () => {
    const { summary } = await recordedRoutes("legacy", calls);
    assert.equal(summary.assets, 1);
    assert.deepEqual(summary.providers, [{ name: "legacy", assets: 1 }]);
    assert.deepEqual(summary.vendors, []);
  });
}
