import assert from "node:assert/strict";
import { test } from "node:test";
import { languageImageSettings } from "../../src/image-model.ts";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
import { defaultRoutes, resolveRoute } from "../../src/routes.ts";
import { layoutViews, turnaroundLayout, turnaroundRoute } from "../../src/turnaround.ts";

test("tiered turnarounds request 2K at the subject's ratio and keep the grid and views", () => {
  const provider = "vercel-ai-gateway";
  const alternate = resolveRoute(
    { roles: {}, routes: { turnaround: { provider, model: "google/gemini-nano-banana-2.1" } } },
    "turnaround",
    [{ id: provider, adapter: gatewayAdapter }],
  );
  const four = ["front", "three-quarter", "side", "back"];
  const three = ["front", "three-quarter", "back"];
  for (const [widthM, depthM, ratio, columns, rows, views] of [
    [undefined, 1, "1:1", 2, 2, four],
    [1, 1, "1:1", 2, 2, four],
    [1.25, 1, "3:2", 2, 2, four],
    [0.8, 0.8, "2:3", 2, 2, four],
    [1, 0.05, "2:3", 1, 3, three],
    [0.8, 0.05, "3:2", 3, 1, three],
  ] as const) {
    const layout = turnaroundLayout(
      widthM === undefined ? undefined : { widthM, depthM, heightM: 1 },
    );
    assert.deepEqual([layout.columns, layout.rows, layoutViews(layout)], [columns, rows, views]);
    for (const base of [defaultRoutes["turnaround"]!, alternate]) {
      const route = turnaroundRoute(base, layout);
      const sent = languageImageSettings(
        route.model,
        route.imageModel!,
        route.size,
        route.providerOptions,
      );
      assert.ok("settings" in sent);
      assert.deepEqual([sent.settings.imageSize, sent.settings.aspectRatio], ["2K", ratio]);
      assert.equal(route.estimatedCostUsd, base === alternate ? 0.116928 : 0.147648);
    }
  }
});
