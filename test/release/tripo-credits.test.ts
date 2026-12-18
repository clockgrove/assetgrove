/** Tripo spend in credits (#1195): the #1070 replay, three tasks that consumed 390 credits in all. */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { TripoProvider } from "../../src/gateway/tripo.ts";
import { tripoAdapter } from "../../src/providers/adapter.ts";
import { resolveRoute } from "../../src/routes.ts";
import type { Routes } from "../../src/routes.ts";
import { Journal, withRunScope, type Clearance } from "../../src/runs/journal.ts";
import { SpendLedger } from "../../src/spend.ts";
import { creditLine } from "../../src/commands/result.ts";
import { compareReading } from "../../src/limits.ts";
import { creditsOf, recordSpend } from "../../src/loop.ts";
import type { RunRecord } from "../../src/loop.ts";

const CREDITS = [150, 130, 110];
const GLB = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]);
const view = {
  role: "turnaround",
  path: "f.png",
  mediaType: "image/png",
  sha256: "a",
  view: "front",
  bytes: new Uint8Array([1]),
};

function tripoFetch(): typeof fetch {
  let tasks = 0;
  return (async (input: string | URL | Request) => {
    const url = String(input);
    const json = (data: unknown) => new Response(JSON.stringify({ code: 0, data }));
    if (url.endsWith("/upload/sts")) return json({ image_token: "tok" });
    if (url.endsWith("/task")) return json({ task_id: `task-${++tasks}` });
    if (url.includes("/task/task-"))
      return json({
        status: "success",
        consumed_credit: CREDITS[Number(url.split("task-")[1]) - 1],
        output: { pbr_model: "https://cdn.example/m.glb" },
      });
    return new Response(GLB);
  }) as typeof fetch;
}

async function replay(usdPerCredit?: number) {
  const stateDir = mkdtempSync(join(tmpdir(), "assetgrove-tripo-credits-"));
  const ledger = SpendLedger.fromSettings({
    stateDir,
    caps: { runUsd: 50, dailyUsd: 50, workItemUsd: 50 },
  });
  const provider = new TripoProvider({
    apiKey: "tsk_test",
    billing: {
      adapter: "tripo",
      providerId: "tripo",
      paid: true,
      settle: "reported",
      reconcile: "lookup",
      limit: { kind: "prepaid", usd: 100 },
    },
    ...(usdPerCredit !== undefined && { usdPerCredit }),
    fetch: tripoFetch(),
    sleep: async () => {},
    polling: { firstMs: 1, maxMs: 1 },
  });
  const budget = new Budget(50, ledger);
  const route = resolveRoute(
    {
      routes: { model3d: { provider: "tripo", model: "tripo/v2.5-20250123", estimatedCostUsd: 2 } },
      roles: {},
    },
    "model3d",
    [{ id: "tripo", adapter: tripoAdapter }],
  );
  const caller = new Caller({
    provider,
    providerName: "tripo",
    budget,
    routes: { model3d: route } as unknown as Routes,
  });
  const records = [];
  const clearance = { digest: "d", record: {} } as unknown as Clearance;
  for (let i = 0; i < CREDITS.length; i++) {
    const dir = mkdtempSync(join(tmpdir(), "assetgrove-tripo-run-"));
    await withRunScope({ journal: new Journal(dir, `r-000000000000000${i}`), clearance }, () =>
      caller.model3d("model3d", `lantern ${i}`, [view]),
    );
    records.push(caller.records.at(-1)!);
  }
  const lines = readFileSync(ledger.path, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  return { ledger, budget, records, settles: lines.filter((l) => l.op === "settle") };
}

test("without usdPerCredit the ledger books the estimates, marked estimated, with the credits beside them", async () => {
  const { ledger, budget, records, settles } = await replay();
  assert.deepEqual(
    settles.map((s) => s.credits),
    CREDITS,
  );
  assert.deepEqual(
    settles.map((s) => s.costUsd),
    [2, 2, 2],
  );
  assert.ok(settles.every((s) => s.estimated === true));
  assert.deepEqual(
    records.map((r) => r.credits),
    CREDITS,
  );
  assert.deepEqual(ledger.status().credits, [
    { provider: "tripo", credits: 390, usd: 6, estimated: true },
  ]);
  assert.deepEqual(budget.credits(), [
    { provider: "tripo", credits: 390, usd: 6, estimated: true },
  ]);
  assert.deepEqual(
    ledger.entries().map((e) => [e.credits, e.estimated]),
    CREDITS.map((c) => [c, true]),
  );
});

test("with usdPerCredit each task books its credits times the rate", async () => {
  const { ledger, settles } = await replay(0.01);
  assert.deepEqual(
    settles.map((s) => s.costUsd),
    CREDITS.map((c) => c * 0.01),
  );
  assert.ok(settles.every((s) => s.estimated === undefined));
  const [tripo] = ledger.status().credits;
  assert.equal(tripo?.credits, 390);
  assert.ok(Math.abs(tripo!.usd - 3.9) < 1e-9);
  assert.equal(tripo?.estimated, false);
});

test("a run record, its text and the limit note give Tripo in credits with the dollars marked an estimate", async () => {
  const { budget, records } = await replay();
  const run = { spentUsd: 0 } as RunRecord;
  recordSpend(run, budget);
  assert.deepEqual(run.credits, [{ provider: "tripo", credits: 390, usd: 6, estimated: true }]);
  const line = creditLine(run.credits![0]!);
  assert.match(line, /390 credits/);
  assert.match(line, /estimate from list prices/);
  assert.deepEqual(creditsOf(records), { credits: 390, costEstimated: true });
  const priced = compareReading(
    { kind: "prepaid", usd: 100 },
    { balance: 900, unit: "credits", source: "tripo" },
  );
  assert.equal(priced.verified, false);
  assert.equal(priced.mismatch, false);
  assert.match(priced.note!, /credits/);
});
