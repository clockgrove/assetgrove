import assert from "node:assert/strict";
import { test } from "node:test";
import { MEDIA_DEFAULT_ROUTES } from "../../src/gateway/cloudflare-media.ts";
import { nativeAlphaRoute } from "../../src/image-output.ts";
import {
  GATEWAY_DEFAULT_ROUTES,
  OPENAI_DEFAULT_ROUTES,
  OPENROUTER_DEFAULT_ROUTES,
} from "../../src/routes.ts";

test("cut-out route defaults request native alpha only where the provider supports it", () => {
  for (const operation of ["still", "sheet", "turnaround"]) {
    for (const routes of [GATEWAY_DEFAULT_ROUTES, OPENAI_DEFAULT_ROUTES])
      assert.ok(nativeAlphaRoute(routes[operation]!));
    for (const routes of [OPENROUTER_DEFAULT_ROUTES, MEDIA_DEFAULT_ROUTES])
      assert.equal(nativeAlphaRoute(routes[operation]!), undefined);
  }
});
