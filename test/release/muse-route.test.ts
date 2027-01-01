import assert from "node:assert/strict";
import { test } from "node:test";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
import { resolveRoute } from "../../src/routes.ts";

test("selecting Muse by model supplies its gateway price, grant and dated limits without changing Kling", () => {
  const providers = [{ id: "gateway", adapter: gatewayAdapter }];
  const original = resolveRoute({ roles: {}, routes: {} }, "video", providers);
  assert.equal(original.model, "klingai/kling-v2.6-i2v");
  assert.equal(original.estimatedCostUsd, 0.35);
  assert.deepEqual(original.providerOptions, { klingai: { mode: "pro" } });
  assert.ok(!("useLimits" in original));
  const video = { provider: "gateway", model: "meta/muse-video-2.0" };
  const route = resolveRoute({ roles: {}, routes: { video } }, "video", providers);
  assert.equal(route.model, video.model);
  assert.equal(route.estimatedCostUsd, 0.4);
  assert.equal(route.providerOptions, undefined);
  assert.deepEqual(route.outputGrant, {
    license: "LicenseRef-meta-api",
    plan: "api",
    commercial: true,
    relabel: true,
  });
  assert.ok(route.providerTerms);
  assert.equal(route.providerTermsAsOf, "2026-12-31");
  assert.deepEqual(
    route.useLimits?.map((l) => [l.url, l.asOf]),
    ["geographic-use-policy", "terms-of-service"].map((path) => [
      "https://dev.meta.ai/legal/" + path,
      "2026-12-31",
    ]),
  );
});
