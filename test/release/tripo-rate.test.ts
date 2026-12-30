import "../fixtures/env.ts";
import { settingsPath } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { settingsRequest } from "../../src/settings-write.ts";

test("the confirmation shows the exact rate the person authorizes", () => {
  const request = settingsRequest(settingsPath, {
    rates: [{ provider: "tripo", usdPerCredit: 0.014 }],
  });
  assert.equal(request.details["providers.tripo.usdPerCredit"], "$0.014 per credit");
});
