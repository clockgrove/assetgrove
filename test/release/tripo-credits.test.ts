/** Tripo spend in credits: the replay, three tasks that consumed 390 credits in all. */
import { writeSettings } from "../fixtures/env.ts";
import { loadSettings, SettingsError } from "../../src/settings.ts";
import { JobStoppedError } from "../../src/errors.ts";
import { defaultRoutes } from "../../src/routes.ts";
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

import { Journal, withRunScope, type Clearance } from "../../src/runs/journal.ts";
import { SpendLedger } from "../../src/spend.ts";
import { compareReading } from "../../src/limits.ts";
import { candidateCredits, recordSpend } from "../../src/loop.ts";
import type { RunRecord } from "../../src/loop.ts";
import { fake } from "../fixtures/tripo.ts";
import { cli } from "../../src/testing/cli.ts";
import { estimatedUsd } from "../../src/spend.ts";

const CREDITS = [150, 130, 110];
const view = {
  role: "turnaround",
  path: "f.png",
  mediaType: "image/png",
  sha256: "a",
  view: "front",
  bytes: new Uint8Array([1]),
};

interface Setup {
  usdPerCredit?: number;
  credits?: Array<number | undefined>;
  statuses?: string[];
  ledger?: SpendLedger;
}

function setup(options: Setup = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), "assetgrove-tripo-credits-"));
  const ledger =
    options.ledger ??
    SpendLedger.fromSettings({ stateDir, caps: { runUsd: 50, dailyUsd: 50, workItemUsd: 50 } });
  const fixture = fake({
    credits: options.credits ?? CREDITS,
    ...(options.statuses !== undefined && { statuses: options.statuses }),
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
    ...(options.usdPerCredit !== undefined && { usdPerCredit: options.usdPerCredit }),
    fetch: fixture.fetch,
    sleep: async () => {},
    polling: { firstMs: 1, maxMs: 1 },
  });
  const budget = new Budget(50, ledger);
  const route = resolveRoute(
    {
      routes: { model3d: { provider: "tripo", model: "tripo/v3.5-20261108", estimatedCostUsd: 2 } },
      roles: {},
    },
    "model3d",
    [{ id: "tripo", adapter: tripoAdapter }],
  );
  const caller = new Caller({
    provider,
    providerName: "tripo",
    budget,
    routes: { ...defaultRoutes, model3d: route },
  });
  return { ledger, budget, caller, fixture, provider };
}

const clearance = { digest: "d", record: {} } as unknown as Clearance;

/** One model3d call in a run journaled in `dir`. */
async function call(caller: Caller, dir: string, runId: string, prompt: string) {
  await withRunScope({ journal: new Journal(dir, runId), clearance }, () =>
    caller.model3d("model3d", prompt, [view]),
  );
  return caller.records.at(-1)!;
}

const runDir = () => mkdtempSync(join(tmpdir(), "assetgrove-tripo-run-"));

function settlesOf(ledger: SpendLedger) {
  return readFileSync(ledger.path, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .filter((l) => l.op === "settle");
}

async function replay(usdPerCredit?: number) {
  const { ledger, budget, caller } = setup(usdPerCredit === undefined ? {} : { usdPerCredit });
  const records = [];
  for (let i = 0; i < CREDITS.length; i++)
    records.push(await call(caller, runDir(), `r-000000000000000${i}`, `lantern ${i}`));
  return { ledger, budget, records, settles: settlesOf(ledger) };
}

const daily = (ledger: SpendLedger) =>
  ledger.status().limits.find((l) => l.limit === "daily")!.credits;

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
  assert.deepEqual(daily(ledger), [{ provider: "tripo", credits: 390, usd: 6, estimated: true }]);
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
  const [tripo] = daily(ledger)!;
  assert.equal(tripo?.credits, 390);
  assert.ok(Math.abs(tripo!.usd - 3.9) < 1e-9);
  assert.equal(tripo?.estimated, false);
});

/** Task 1 fails having consumed 150 credits (its poll, cost and credit lookups); task 2 succeeds with 130. */
const FAILED_THEN_RETRIED = {
  credits: [150, 130],
  statuses: ["failed", "failed", "failed", "success"],
};

test("a failed Tripo task settles at its looked-up credits times the rate, its retry at its own", async () => {
  const { ledger, budget, caller } = setup({ usdPerCredit: 0.01, ...FAILED_THEN_RETRIED });
  await call(caller, runDir(), "r-00000000000000f0", "lantern");
  const settles = settlesOf(ledger);
  assert.deepEqual(
    settles.map((s) => [s.credits, Math.round(s.costUsd * 100) / 100, s.estimated]),
    [
      [150, 1.5, undefined],
      [130, 1.3, undefined],
    ],
  );
  const [tripo] = budget.credits();
  assert.equal(tripo?.credits, 280);
  assert.ok(Math.abs(tripo!.usd - 2.8) < 1e-9);
  assert.equal(tripo?.estimated, false);
});

test("without a rate a failed Tripo task keeps its reservation, marked estimated, with its credits", async () => {
  const { ledger, caller } = setup(FAILED_THEN_RETRIED);
  await call(caller, runDir(), "r-00000000000000f1", "lantern");
  assert.deepEqual(
    settlesOf(ledger).map((s) => [s.credits, s.costUsd, s.estimated]),
    [
      [150, 2, true],
      [130, 2, true],
    ],
  );
});

test("runs show gives a journaled Tripo call's credits beside its estimated dollars", async () => {
  const runs = mkdtempSync(join(tmpdir(), "assetgrove-tripo-runs-"));
  const runId = "r-00000000000000a1";
  const { caller } = setup();
  await call(caller, join(runs, runId), runId, "lantern");
  const shown = await cli(["runs", "show", runId, "--runs", runs, "--json"]);
  const journal = (JSON.parse(shown.stdout) as { journal: Array<Record<string, unknown>> }).journal;
  assert.deepEqual(
    journal.map((c) => [c["provider"], c["credits"], c["costUsd"], c["costSource"]]),
    [["tripo", 150, 2, "estimate"]],
  );
});

test("spend totals mark the part that is an estimate from list prices", async () => {
  const unpriced = await replay();
  const limit = (ledger: SpendLedger) =>
    ledger.status().limits.find((l) => l.limit === "daily")!.spentEstimatedUsd;
  assert.equal(limit(unpriced.ledger), 6);
  assert.equal(estimatedUsd(unpriced.budget.credits()), 6);
  const priced = await replay(0.01);
  assert.equal(limit(priced.ledger), undefined);
  assert.equal(estimatedUsd(priced.budget.credits()), 0);
});

test("a run record, the candidate and a credit balance reading give Tripo in credits, dollars marked an estimate", async () => {
  const { budget, records } = await replay();
  const run = { spentUsd: 0 } as RunRecord;
  recordSpend(run, budget);
  assert.deepEqual(run.credits, [{ provider: "tripo", credits: 390, usd: 6, estimated: true }]);
  assert.deepEqual(candidateCredits(records), {
    credits: 390,
    costEstimated: true,
  });
  const priced = compareReading(
    { kind: "prepaid", usd: 100 },
    { balance: 900, unit: "credits", source: "tripo" },
  );
  assert.equal(priced.verified, false);
  assert.equal(priced.mismatch, false);
  const usd = compareReading(
    { kind: "prepaid", usd: 100 },
    { balance: 9, balanceUsd: 9, unit: "usd", source: "tripo" },
  );
  assert.equal(usd.verified, true);
});

test("a journaled Tripo call keeps its credits and estimate in the resumed run, settled once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "assetgrove-tripo-resume-"));
  const first = setup();
  await call(first.caller, dir, "r-0000000000000009", "lantern");
  const resumed = setup({ ledger: first.ledger });
  await call(resumed.caller, dir, "r-0000000000000009", "lantern");
  assert.equal(settlesOf(first.ledger).length, 1);
  assert.deepEqual(resumed.budget.credits(), [
    { provider: "tripo", credits: 150, usd: 2, estimated: true },
  ]);
  const run = { spentUsd: 0 } as RunRecord;
  recordSpend(run, resumed.budget);
  assert.deepEqual(run.credits, resumed.budget.credits());
});

test("a Tripo task that reports no credits_consumed keeps its estimate mark and counts it as uncounted", async () => {
  const { ledger, budget, caller } = setup({ credits: [undefined] });
  const record = await call(caller, runDir(), "r-0000000000000001", "lantern");
  assert.equal(record.credits, null);
  const [settle] = settlesOf(ledger);
  assert.equal(settle.credits, null);
  assert.equal(settle.estimated, true);
  const expected = [{ provider: "tripo", credits: 0, usd: 2, estimated: true, uncounted: 1 }];
  assert.deepEqual(budget.credits(), expected);
  assert.deepEqual(daily(ledger), expected);
  assert.deepEqual(candidateCredits([record]), {
    credits: 0,
    costEstimated: true,
    creditsUncounted: 1,
  });
});

test("each spend total gives the credits of the calls it counts, past the daily window too", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "assetgrove-tripo-scope-"));
  let now = new Date("2026-12-01T00:00:00Z");
  const ledger = SpendLedger.fromSettings(
    { stateDir, caps: { runUsd: 50, dailyUsd: 50, workItemUsd: 50 } },
    { workItem: "item-1", now: () => now },
  );
  const { caller } = setup({ ledger });
  await call(caller, runDir(), "r-0000000000000001", "a");
  now = new Date(now.getTime() + 25 * 60 * 60 * 1000);
  const limits = ledger.status().limits;
  const item = limits.find((l) => l.limit === "work-item")!;
  assert.equal(item.spentUsd, 2);
  assert.deepEqual(item.credits, [{ provider: "tripo", credits: 150, usd: 2, estimated: true }]);
  const day = limits.find((l) => l.limit === "daily")!;
  assert.equal(day.spentUsd, 0);
  assert.equal(day.credits, undefined);
});

test("priced and estimated Tripo spend stay apart when a rate is set mid-window", async () => {
  const unpriced = setup({ credits: [150] });
  await call(unpriced.caller, runDir(), "r-0000000000000001", "a");
  const priced = setup({ usdPerCredit: 0.01, credits: [130], ledger: unpriced.ledger });
  await call(priced.caller, runDir(), "r-0000000000000002", "b");
  const sums = daily(unpriced.ledger)!;
  assert.equal(sums.length, 2);
  const [rated, estimate] = sums;
  assert.equal(rated!.estimated, false);
  assert.equal(rated!.credits, 130);
  assert.ok(Math.abs(rated!.usd - 1.3) < 1e-9);
  assert.deepEqual(estimate, { provider: "tripo", credits: 150, usd: 2, estimated: true });
});

test("a legacy open Tripo job stops the run even under a different model key", async () => {
  const { caller, fixture } = setup();
  const dir = runDir(),
    id = "r-0000000000000008";
  new Journal(join(dir, id), id).writeJob({
    callKey: "a".repeat(64),
    provider: "tripo",
    operation: "model3d",
    attempt: 1,
    key: "old",
    reservedUsd: 0.5,
    handle: "old-task",
  });
  for (const run of [id, "r-0000000000000009"])
    await assert.rejects(call(caller, join(dir, run), run, "lantern"), JobStoppedError);
  assert.equal(fixture.calls.length, 0);
});

test("Tripo generation selects the planned model at the triangle boundary and respects pins", async () => {
  const { provider, fixture, budget } = setup();
  for (const [triangles, pin, expected] of [
    [19999, undefined, "v3.1-20260211"],
    [20000, undefined, "v3.1-20260211"],
    [20001, undefined, "v3.5-20261108"],
    [undefined, undefined, "v3.5-20261108"],
    [50000, "v3.5-20261108", "v3.5-20261108"],
    [undefined, "P2-20260801", "P2-20260801"],
  ] as const) {
    const route = resolveRoute(
      { roles: {}, routes: pin ? { model3d: { provider: "tripo", model: "tripo/" + pin } } : {} },
      "model3d",
      [{ id: "tripo", adapter: tripoAdapter }],
    );
    const caller = new Caller({
      provider,
      providerName: "tripo",
      budget,
      routes: { ...defaultRoutes, model3d: route },
    });
    await withRunScope({ clearance }, () =>
      caller.model3d("model3d", "robot", [view], undefined, triangles),
    );
    assert.equal(caller.records[0]?.model, "tripo/" + expected);
    const body = fixture.calls.findLast((c) => c.url.includes("/generation/"))!.body as {
      model: string;
      smart_low_poly?: boolean;
    };
    assert.equal(body.model, expected);
    assert.equal(body.smart_low_poly, expected === "v3.1-20260211" ? true : undefined);
  }
});

test("retired Tripo settings fail while loading either override section", () => {
  for (const section of ["routes", "roles"]) {
    writeSettings({
      providers: { custom: { adapter: "tripo" } },
      [section]: { model3d: { provider: "custom", model: "tripo/v2.5-20250123" } },
    });
    assert.throws(() => loadSettings(), SettingsError);
  }
});

test("Tripo reserves per clip and settles the batch at consumed credits", async (t) => {
  const { caller, budget } = setup({ usdPerCredit: 0.01, credits: [17] });
  const reserve = t.mock.method(budget, "reserve");
  await withRunScope({ clearance }, () =>
    caller.clips3d("clips3d", "rig", ["preset:idle", "preset:walk"]),
  );
  assert.equal(reserve.mock.calls[0]?.arguments[0], 0.2);
  assert.equal(budget.spentUsd, 0.17);
  assert.equal(defaultRoutes.model3d.estimatedCostUsd, 0.4);
  assert.equal(defaultRoutes.rig3d.estimatedCostUsd, 0.25);
});

test("local Tripo refusals settle at zero without HTTP", async () => {
  const { caller, fixture, ledger } = setup();
  const generate = () => caller.model3d("model3d", "robot", [view], undefined, 2000001);
  await assert.rejects(withRunScope({ clearance }, generate));
  assert.equal(fixture.calls.length, 0);
  assert.equal(settlesOf(ledger)[0].costUsd, 0);
});
