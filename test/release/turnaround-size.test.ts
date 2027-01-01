import assert from "node:assert/strict";
import { test } from "node:test";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
import { OPENAI_DEFAULT_ROUTES, resolveRoute } from "../../src/routes.ts";
import { turnaroundLayout, turnaroundRoute } from "../../src/turnaround.ts";

test("the project's own turnaround size and price survive planning", () => {
  const provider = "vercel-ai-gateway";
  const route = resolveRoute(
    {
      roles: {},
      routes: { turnaround: { provider, model: "google/gemini-nano-banana-3", size: "1024x1024" } },
    },
    "turnaround",
    [{ id: provider, adapter: gatewayAdapter }],
  );
  const sheet = turnaroundRoute(route, turnaroundLayout(undefined));
  assert.deepEqual([sheet.size, sheet.estimatedCostUsd], ["1024x1024", 0.130848]);
});

test("exact-pixel turnarounds keep the route and layout dimensions", () => {
  const route = OPENAI_DEFAULT_ROUTES["turnaround"]!;
  assert.equal(turnaroundRoute(route, undefined).size, "1024x1024");
  const tall = turnaroundLayout({ widthM: 1, heightM: 2, depthM: 1 });
  assert.equal(turnaroundRoute(route, tall).size, "1024x1536");
});
