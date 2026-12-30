import "../fixtures/env.ts";
import { cleared } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { failureOutcome } from "../../src/commands/result.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { defaultRoutes } from "../../src/routes.ts";

test("a direct Caller paid call without a clearance exits 8", async () => {
  let calls = 0;
  const provider = new ScriptedProvider(
    {
      paid: true,
      image: () => {
        calls++;
        return { images: [{ mediaType: "image/png", bytes: new Uint8Array([1]) }] };
      },
      vision: () => ({ text: "ok" }),
    },
    { limit: { kind: "prepaid", usd: 10 } },
  );
  const caller = () =>
    new Caller({
      provider,
      providerName: "scripted",
      budget: new Budget(5),
      routes: defaultRoutes,
    });
  const error = await caller()
    .image("still", "a fox", [])
    .then(
      () => assert.fail("the call was made"),
      (e: unknown) => e,
    );
  const outcome = failureOutcome(error);
  assert.equal(outcome.exitCode, 8);
  assert.equal(outcome.error?.code, "confirmation_required");
  assert.equal(calls, 0);
  // Under a confirmed spend's clearance the same call is made.
  await cleared(() => caller().image("still", "a fox", []));
  assert.equal(calls, 1);
});
