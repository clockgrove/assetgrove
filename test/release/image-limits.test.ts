import { cleared, ledgerPath } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { SpendLedger } from "../../src/spend.ts";

test("the retry needs room under both the run and daily limits", async () => {
  for (const [runUsd, dailyUsd, attempts] of [
    [0.5, 1, 1],
    [1, 0.5, 1],
    [1, 1, 2],
  ] as const) {
    const ledger = new SpendLedger({
      path: ledgerPath + runUsd + dailyUsd,
      caps: { runUsd, dailyUsd, workItemUsd: 1 },
      daily: { settings: dailyUsd },
      workItemLimit: { settings: 1 },
    });
    const provider = new ScriptedProvider(
      { paid: true, image: () => ({ images: [], costUsd: 0.5 }), vision: () => ({ text: "" }) },
      { limit: { kind: "prepaid", usd: 1 } },
    );
    const still = { model: "test", estimatedCostUsd: 0.5 };
    const budget = new Budget(runUsd, ledger);
    const caller = new Caller({ provider, budget, routes: { ...defaultRoutes, still } });
    await assert.rejects(cleared(() => caller.image("still", "fern", [])));
    assert.equal(provider.calls.length, attempts);
    const costs = ledger.entries().map((e) => e.costUsd);
    assert.deepEqual(costs, dailyUsd === 0.5 ? [0.5, 0] : Array(attempts).fill(0.5));
  }
});
