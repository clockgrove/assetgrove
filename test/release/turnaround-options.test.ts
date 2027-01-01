import assert from "node:assert/strict";
import { test } from "node:test";
import { languageImageSettings } from "../../src/image-model.ts";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
import { resolveRoute } from "../../src/routes.ts";
import { turnaroundLayout, turnaroundRoute } from "../../src/turnaround.ts";

test("turnaround provider options set the reserved tier while bounds choose the ratio", () => {
  const provider = "vercel-ai-gateway";
  const model = "google/gemini-3-pro-image";
  for (const [google, tier, price] of [
    [{ imageConfig: { imageSize: "4K", aspectRatio: "16:9" } }, "4K", 0.336896],
    [{ responseFormat: [{ type: "image", aspectRatio: "16:9" }] }, "2K", 0.231296],
  ] as const) {
    const turnaround = { provider, model, providerOptions: { google } };
    const route = resolveRoute({ roles: {}, routes: { turnaround } }, "turnaround", [
      { id: provider, adapter: gatewayAdapter },
    ]);
    for (const [bounds, ratio] of [
      [undefined, "16:9"],
      [{ widthM: 2, depthM: 1, heightM: 1 }, "3:2"],
      [{ widthM: 2, depthM: 0.05, heightM: 1 }, "2:3"],
    ] as const) {
      const sheet = turnaroundRoute(route, turnaroundLayout(bounds, route));
      const sent = languageImageSettings(
        model,
        sheet.imageModel!,
        sheet.size,
        sheet.providerOptions,
      );
      assert.ok("settings" in sent);
      assert.deepEqual([sent.settings.imageSize, sent.settings.aspectRatio], [tier, ratio]);
      assert.equal(sheet.estimatedCostUsd, price);
    }
  }
});
