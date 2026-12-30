import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { InputError } from "../../src/errors.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import tone from "../fixtures/audio-script.ts";
import { defaultRoutes, STABILITY_DEFAULT_ROUTES } from "../../src/routes.ts";

test("a direct Stability call refuses a short clip before generation", async () => {
  const provider = new ScriptedProvider(tone);
  const caller = new Caller({
    provider,
    budget: new Budget(1),
    routes: { ...defaultRoutes, ...STABILITY_DEFAULT_ROUTES },
  });
  await assert.rejects(
    caller.audio("audio", "wind", { parameters: { durationS: 0.5 } }),
    InputError,
  );
  assert.deepEqual(provider.calls, []);
});
