/**
 * Billing: where a call's cost comes from (`settle`) and whether it can be looked up
 * later (`reconcile`) are separate; `paid` is core's; a settle above the route's estimate holds;
 * a provider's own `estimate` may only lower a reservation.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Budget, BudgetExceededError, EstimateAboveCeilingError } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { errorOutcome } from "../../src/commands/runner.ts";
import type { Billing, GenerationProvider, VisionRequest } from "../../src/gateway/provider.ts";
import type { Script } from "../../src/gateway/scripted.ts";
import { CORE_ADAPTERS, corePaid, createProvider } from "../../src/providers/adapter.ts";
import type { ProviderAdapter } from "../../src/providers/adapter.ts";
import { finishRunReconcile, retryPending } from "../../src/reconcile.ts";
import { defaultRoutes } from "../../src/routes.ts";
import type { Routes } from "../../src/routes.ts";
import { Journal, withRunScope } from "../../src/runs/journal.ts";
import { GROUPING_MAX_OUTPUT_TOKENS, proposeGrouping } from "../../src/sheet/group.ts";
import type { Clearance } from "../../src/runs/journal.ts";
import { HOLDS_FILE, SpendLedger, assertNoOpenHold, readHolds } from "../../src/spend.ts";
import type { Hold } from "../../src/spend.ts";

const RUN_ID = "r-00000000000000b1";

/** The caps a run confirms: the settings', with the run's own cap when given. */
const capsOf = (
  settings: Parameters<typeof SpendLedger.fromSettings>[0],
  runUsd = settings.caps.runUsd,
) => ({
  runUsd,
  limits: SpendLedger.fromSettings(settings, { env: {} }).limitsOf(),
});

/** The hold when it broke a cap. */
const capped = (hold: Hold | undefined) => (hold?.reason === "cap-broken" ? hold : undefined);
const CEILING = 0.05;
const ROUTE = "scripted:still:m-1";
const clearance = { digest: "d", record: {} } as unknown as Clearance;
const PNG = { mediaType: "image/png", bytes: new Uint8Array([1]) };
const temporary: string[] = [];
after(async () => {
  for (const dir of temporary) await rm(dir, { recursive: true, force: true });
});

/** A paid scripted provider's script: settles and reconciles as given, reports `costUsd`. */
function paidScript(over: Partial<Script> & { costUsd?: number } = {}): Script & {
  images: number;
  estimates: number;
} {
  const { costUsd, ...rest } = over;
  const script = {
    images: 0,
    estimates: 0,
    paid: true,
    image() {
      script.images++;
      return { images: [PNG], ...(costUsd !== undefined && { costUsd }) };
    },
    vision() {
      return { text: "" };
    },
    ...rest,
  };
  return script;
}

/** A state directory and run directory, the settings reconcile reads, and the run's ledger. */
async function world() {
  const stateDir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-billing-")));
  temporary.push(stateDir);
  const runDir = join(stateDir, "runs", RUN_ID);
  mkdirSync(runDir, { recursive: true });
  const settings = {
    stateDir,
    caps: { runUsd: 10, dailyUsd: 100, workItemUsd: 100 },
    reconcile: {},
    spend: { acknowledgedHolds: [] as string[] },
  };
  return { stateDir, runDir, settings, ledger: SpendLedger.fromSettings(settings, { env: {} }) };
}

/** One paid `still` call on the scripted adapter inside a confirmed run. */
async function still(
  script: Script,
  w: Awaited<ReturnType<typeof world>>,
  log?: string[],
  capUsd = 5,
) {
  const configured = createProvider(
    "scripted",
    { limit: { kind: "prepaid", usd: 100 } },
    { script },
  );
  const routes = {
    still: { provider: "scripted", model: "m-1", estimatedCostUsd: CEILING },
  } as unknown as Routes;
  const caller = new Caller({
    provider: configured.provider,
    providerName: "scripted",
    budget: new Budget(capUsd, w.ledger),
    routes,
    ...(log !== undefined && { log: (line: string) => log.push(line) }),
  });
  await withRunScope({ journal: new Journal(w.runDir, RUN_ID), clearance }, () =>
    caller.image("still", "a lantern", []),
  );
  return { configured, record: caller.records[0]! };
}

test("each settle and reconcile pairing settles and reconciles as declared", async () => {
  const cases = [
    // The reported cost is settled and compared with the looked-up cost.
    {
      settle: "reported",
      reconcile: "lookup",
      cost: 0.02,
      source: "provider",
      status: "reconciled",
    },
    // The reported cost is settled; nothing can be looked up.
    {
      settle: "reported",
      reconcile: "unavailable",
      cost: 0.02,
      source: "provider",
      status: "unavailable",
    },
    // The estimate is settled; the lookup settles it to the provider's cost, compared on neither side.
    {
      settle: "declared",
      reconcile: "lookup",
      cost: CEILING,
      source: "estimate",
      status: "reconciled",
      settledTo: 0.02,
    },
    // The estimate is settled and stays.
    {
      settle: "declared",
      reconcile: "unavailable",
      cost: CEILING,
      source: "estimate",
      status: "unavailable",
    },
  ] as const;
  for (const c of cases) {
    const what = `${c.settle}/${c.reconcile}`;
    const w = await world();
    const script = paidScript({
      settle: c.settle,
      reconcile: c.reconcile,
      costUsd: 0.02,
      ...(c.reconcile === "lookup" && { callCost: () => 0.02 }),
    });
    const { configured, record } = await still(script, w);
    assert.equal(configured.provider.billing.settle, c.settle, what);
    assert.equal(configured.provider.billing.reconcile, c.reconcile, what);
    assert.equal(record.costUsd, c.cost, what);
    assert.equal(record.costSource, c.source, what);
    const [call] = w.ledger.entries();
    assert.equal(call?.amountUsd, CEILING, `${what}: reserves the route's estimate`);
    assert.equal(call?.costUsd, c.cost, `${what}: settles as declared`);

    const [entry] = await finishRunReconcile(
      { settings: w.settings, providers: [configured] },
      { runId: RUN_ID, runDir: w.runDir, providers: ["scripted"], caps: capsOf(w.settings) },
    );
    assert.equal(entry?.status, c.status, what);
    if ("settledTo" in c) {
      assert.equal(entry?.settled, 1, `${what}: the estimate is settled to the looked-up cost`);
      assert.equal(w.ledger.runCalls(RUN_ID)[0]?.costUsd, c.settledTo, what);
    }
    assert.equal(existsSync(join(w.stateDir, HOLDS_FILE)), false, `${what}: no hold`);
  }
});

test("a looked-up cost above the route's estimate holds only when it breaks the run cap", async () => {
  const cases = [
    // `declared`: the looked-up cost is the first the ledger sees of the real cost.
    { settle: "declared", reported: 0.02 },
    // `reported` with no cost in the result settles at the reservation, as `declared` does.
    { settle: "reported", reported: undefined },
  ] as const;
  for (const c of cases) {
    for (const [looked, runUsd] of [
      [0.75, 0.5],
      [0.75, 10],
      [0.02, 0.5],
    ] as const) {
      const what = `${c.settle}/lookup at $${looked} under a $${runUsd} run cap`;
      const w = await world();
      w.settings.caps.runUsd = runUsd;
      const script = paidScript({
        settle: c.settle,
        reconcile: "lookup",
        ...(c.reported !== undefined && { costUsd: c.reported }),
        callCost: () => looked,
      });
      const { configured, record } = await still(script, w);
      assert.equal(record.costSource, "estimate", what);
      const [entry] = await finishRunReconcile(
        { settings: w.settings, providers: [configured] },
        { runId: RUN_ID, runDir: w.runDir, providers: ["scripted"], caps: capsOf(w.settings) },
      );
      assert.equal(w.ledger.runCalls(RUN_ID)[0]?.costUsd, looked, `${what}: settled`);
      const holds = existsSync(join(w.stateDir, HOLDS_FILE)) ? readHolds(w.stateDir) : [];
      if (looked > runUsd) {
        assert.equal(entry?.status, "held", what);
        assert.equal(holds.length, 1, what);
        assert.equal(entry?.holdId, holds[0]?.id, what);
        assert.equal(holds[0]?.reason, "cap-broken", what);
        assert.equal(capped(holds[0])?.cap, "run", what);
        assert.equal(holds[0]?.route, ROUTE, what);
        assert.equal(holds[0]?.ledgerUsd, CEILING, what);
        assert.equal(holds[0]?.providerUsd, looked, what);
        assert.throws(() => assertNoOpenHold(w.settings), /spend hold/, what);
      } else {
        assert.equal(entry?.status, "reconciled", what);
        assert.equal(holds.length, 0, what);
      }
    }
  }
});

/** Two estimate-sourced calls of one run whose costs the provider reports as `costs`, in order. */
async function twoLookedUp(w: Awaited<ReturnType<typeof world>>, costs: readonly number[]) {
  const ids: string[] = [];
  const script = paidScript({
    settle: "declared",
    reconcile: "lookup",
    callCost: (id: string) => costs[ids.indexOf(id)],
  });
  const configured = createProvider(
    "scripted",
    { limit: { kind: "prepaid", usd: 100 } },
    { script },
  );
  const routes = {
    still: { provider: "scripted", model: "m-1", estimatedCostUsd: CEILING },
  } as unknown as Routes;
  const caller = new Caller({
    provider: configured.provider,
    providerName: "scripted",
    budget: new Budget(5, w.ledger),
    routes,
  });
  await withRunScope({ journal: new Journal(w.runDir, RUN_ID), clearance }, async () => {
    for (const prompt of ["a lantern", "a kettle"]) await caller.image("still", prompt, []);
  });
  for (const record of caller.records) ids.push(record.requestId!);
  return configured;
}

test("reconcile settles every looked-up cost before it judges the caps", async () => {
  for (const [costs, held] of [
    // $0.09 in all under a $0.10 cap, though the first lookup alone puts $0.11 against it.
    [[0.06, 0.03], false],
    [[0.06, 0.055], true],
  ] as const) {
    const what = `lookups at ${costs.join(" and ")}`;
    const w = await world();
    w.settings.caps.runUsd = 0.1;
    const configured = await twoLookedUp(w, costs);
    const [entry] = await finishRunReconcile(
      { settings: w.settings, providers: [configured] },
      { runId: RUN_ID, runDir: w.runDir, providers: ["scripted"], caps: capsOf(w.settings) },
    );
    assert.deepEqual(
      entry?.corrected?.map((c) => [c.estimateUsd, c.costUsd]),
      costs.map((c) => [CEILING, c]),
      `${what}: the result reports each estimate and its cost`,
    );
    const holds = existsSync(join(w.stateDir, HOLDS_FILE)) ? readHolds(w.stateDir) : [];
    assert.equal(holds.length, held ? 1 : 0, what);
    assert.equal(entry?.status, held ? "held" : "reconciled", what);
    if (held) {
      assert.equal(capped(holds[0])?.cap, "run", what);
      assert.equal(entry?.why, holds[0]?.why, `${what}: the result says why`);
      assert.match(entry?.why ?? "", /\$0\.1150 of its \$0\.10 cap/, what);
    }
  }
});

test("reconcile judges a looked-up cost against the caps the run confirmed, pending or not", async () => {
  for (const pending of [false, true]) {
    const what = pending ? "a retried lookup" : "the run's end";
    const w = await world();
    let reported = !pending;
    const script = paidScript({
      settle: "declared",
      reconcile: "lookup",
      callCost: () => (reported ? 0.75 : undefined),
    });
    const { configured } = await still(script, w);
    // The settings allow $10; the person confirmed $0.50 for the run.
    const [entry] = await finishRunReconcile(
      { settings: w.settings, providers: [configured] },
      { runId: RUN_ID, runDir: w.runDir, providers: ["scripted"], caps: capsOf(w.settings, 0.5) },
    );
    let result = entry;
    if (pending) {
      assert.equal(entry?.status, "pending", what);
      reported = true;
      [result] = await retryPending({ settings: w.settings, providers: [configured] });
    }
    assert.equal(result?.status, "held", what);
    const [hold] = readHolds(w.stateDir);
    assert.deepEqual([capped(hold)?.cap, capped(hold)?.capUsd], ["run", 0.5], what);
    assert.match(result?.why ?? "", /\$0\.7500, above its \$0\.0500 estimate/, what);
    assert.deepEqual(
      result?.corrected?.map((c) => [c.estimateUsd, c.costUsd]),
      [[CEILING, 0.75]],
      what,
    );
  }
  // A profile's lower daily limit, carried with the run, is the one judged.
  const w = await world();
  const { configured } = await still(
    paidScript({ settle: "declared", reconcile: "lookup", callCost: () => 0.75 }),
    w,
  );
  const [entry] = await finishRunReconcile(
    { settings: w.settings, providers: [configured] },
    {
      runId: RUN_ID,
      runDir: w.runDir,
      providers: ["scripted"],
      caps: { runUsd: 10, limits: { dailyUsd: 0.5, workItemUsd: 100 } },
    },
  );
  assert.equal(entry?.status, "held");
  assert.equal(capped(readHolds(w.stateDir)[0])?.cap, "daily");
});

test("concurrent calls hold on whichever settle takes the spend past the run cap", async () => {
  const w = await world();
  const budget = new Budget(0.1, w.ledger);
  const ceiling = { ceilingUsd: CEILING, provider: "scripted", route: ROUTE };
  const first = budget.reserve(CEILING, "the first call", ROUTE);
  const second = budget.reserve(CEILING, "the second call", ROUTE);
  assert.equal(budget.settle(first, 0.06, { ceiling }), undefined, "$0.06 of $0.10");
  // The second meets its estimate, yet it is the settle that breaks the cap.
  const hold = budget.settle(second, 0.05, { ceiling });
  assert.equal(capped(hold)?.cap, "run");
  assert.ok(Math.abs((capped(hold)?.spentUsd ?? 0) - 0.11) < 1e-9);
  assert.match(hold?.why ?? "", /within its \$0\.0500 estimate/);
  assert.equal(readHolds(w.stateDir).length, 1, "one hold for one broken cap");
});

test("a ledger limit is judged on settled spend, not on reservations still open", async () => {
  for (const [secondUsd, held] of [
    [0.03, false],
    [0.05, true],
  ] as const) {
    const what = `the second call at $${secondUsd}`;
    const w = await world();
    w.settings.caps.dailyUsd = 0.1;
    const ledger = SpendLedger.fromSettings(w.settings, { env: {} });
    const budget = new Budget(10, ledger);
    const ceiling = { ceilingUsd: CEILING, provider: "scripted", route: ROUTE };
    const first = budget.reserve(CEILING, "the first call", ROUTE);
    const second = budget.reserve(CEILING, "the second call", ROUTE);
    // $0.06 settled and $0.05 still reserved: $0.11 against the $0.10 daily limit, but not spent.
    assert.equal(budget.settle(first, 0.06, { ceiling }), undefined, what);
    const hold = budget.settle(second, secondUsd, { ceiling });
    assert.equal(capped(hold)?.cap, held ? "daily" : undefined, what);
    assert.equal(existsSync(join(w.stateDir, HOLDS_FILE)), held, what);
  }
});

test("a billing that does not declare settle and reconcile is refused", () => {
  const pack = (billing: Record<string, unknown>): ProviderAdapter => ({
    id: "pack:old",
    capabilities: ["image"],
    fixedHosts: ["api.pack.example.test"],
    endpointFromSettings: false,
    create: (c): GenerationProvider =>
      ({
        billing: {
          adapter: "pack:old",
          providerId: c.providerId,
          paid: true,
          hosts: ["api.pack.example.test"],
          ...billing,
        },
        generateImage: () => Promise.reject(new Error("not called")),
        analyzeImages: () => Promise.reject(new Error("not called")),
      }) as unknown as GenerationProvider,
  });
  for (const billing of [
    { reconcile: "unavailable" },
    { reconcile: "per-call-cost" },
    { settle: "reported", reconcile: "per-call-cost" },
    { settle: "provider", reconcile: "lookup" },
  ])
    assert.throws(
      () => createProvider("p", { adapter: "pack:old" }, { adapters: [pack(billing)] }),
      /pack:old adapter's billing declares settle .* billing must declare settle "reported" or "declared" and reconcile "lookup" or "unavailable"/,
      JSON.stringify(billing),
    );
  const ok = createProvider(
    "p",
    { adapter: "pack:old" },
    { adapters: [pack({ settle: "reported", reconcile: "unavailable" })] },
  );
  assert.equal(ok.provider.billing.settle, "reported");
});

test("every core adapter declares settle and reconcile", () => {
  const expected: Record<string, [Billing["settle"], Billing["reconcile"]]> = {
    "vercel-ai-gateway": ["reported", "lookup"],
    openrouter: ["reported", "lookup"],
    cloudflare: ["reported", "unavailable"],
    anthropic: ["declared", "unavailable"],
    openai: ["declared", "unavailable"],
    tripo: ["reported", "lookup"],
    stability: ["reported", "unavailable"],
    elevenlabs: ["declared", "unavailable"],
    "codex-sound": ["declared", "unavailable"],
    "openai-compatible": ["declared", "unavailable"],
    scripted: ["reported", "unavailable"],
  };
  assert.deepEqual(CORE_ADAPTERS.map((a) => a.id).sort(), Object.keys(expected).sort());
  for (const adapter of CORE_ADAPTERS) {
    const entry =
      adapter.id === "openai-compatible"
        ? { adapter: adapter.id, baseURL: "https://models.example.test/v1" }
        : { adapter: adapter.id };
    const { provider } = createProvider(`p-${adapter.id}`, entry, { env: {} });
    const { settle, reconcile, callCost } = provider.billing;
    assert.deepEqual([settle, reconcile], expected[adapter.id], adapter.id);
    assert.equal(callCost !== undefined, reconcile === "lookup", `${adapter.id}: callCost`);
  }
});

/** A pack's adapter that declares its provider free, on a fixed host or one from settings. */
function freePack(endpointFromSettings: boolean): ProviderAdapter {
  const billing = (providerId: string): Billing => ({
    adapter: "pack:free",
    providerId,
    paid: false,
    hosts: ["api.pack.example.test"],
    settle: "declared",
    reconcile: "unavailable",
  });
  return {
    id: "pack:free",
    capabilities: ["image"],
    fixedHosts: ["api.pack.example.test"],
    endpointFromSettings,
    create: (c): GenerationProvider & { parts: Billing[] } => ({
      billing: billing(c.providerId),
      parts: [billing(c.providerId)],
      billingFor: () => billing(c.providerId),
      generateImage: () => Promise.reject(new Error("not called")),
      analyzeImages: () => Promise.reject(new Error("not called")),
    }),
  };
}

test("a pack that claims free is paid unless settings say free on a loopback endpoint", () => {
  const fixed = createProvider("p", { adapter: "pack:free" }, { adapters: [freePack(false)] });
  assert.equal(fixed.provider.billing.paid, true, "a fixed host is paid");
  assert.equal(fixed.provider.billingFor?.("image").paid, true, "each kind's billing too");
  const parts = (fixed.provider as unknown as { parts: Billing[] }).parts;
  assert.deepEqual(
    parts.map((b) => b.paid),
    [true],
    "and each part",
  );

  const remote = createProvider(
    "p",
    { adapter: "pack:free", baseURL: "https://api.pack.example.test/v1", free: true },
    { adapters: [freePack(true)] },
  );
  assert.equal(remote.provider.billing.paid, true, "free on a non-loopback host is still paid");

  const local = createProvider(
    "p",
    { adapter: "pack:free", baseURL: "http://127.0.0.1:8080/v1", free: true },
    { adapters: [freePack(true)] },
  );
  assert.equal(local.provider.billing.paid, false, "free on a loopback host");
  assert.equal(local.provider.billingFor?.("image").paid, false);

  const unmarked = createProvider(
    "p",
    { adapter: "pack:free", baseURL: "http://localhost:8080/v1" },
    { adapters: [freePack(true)] },
  );
  assert.equal(unmarked.provider.billing.paid, true, "loopback without free is paid");

  assert.equal(corePaid({ free: true, baseURL: "http://[::1]:8080/" }), false);
  assert.equal(corePaid({ free: true, baseURL: "http://127.0.0.1.example.test/" }), true);
  assert.equal(corePaid({ free: true }), true, "free with no endpoint is paid");
});

test("a settle above the route's estimate within the caps is counted and holds nothing", async () => {
  for (const cost of [0.01, CEILING]) {
    const w = await world();
    const { record } = await still(paidScript({ costUsd: cost }), w);
    assert.equal(record.costUsd, cost);
    assert.equal(existsSync(join(w.stateDir, HOLDS_FILE)), false, `$${cost} settles normally`);
  }
  const w = await world();
  const { record } = await still(paidScript({ costUsd: 0.08 }), w);
  assert.equal(record.costUsd, 0.08);
  assert.ok(record.overrun, "the overshoot is reported on the call record");
  assert.equal(w.ledger.runCalls(RUN_ID)[0]?.costUsd, 0.08, "and counted in the ledger");
  assert.equal(existsSync(join(w.stateDir, HOLDS_FILE)), false);
  assertNoOpenHold(w.settings);
});

test("a settle above the route's estimate that breaks the run cap appends a spend hold", async () => {
  const w = await world();
  const log: string[] = [];
  const { record } = await still(paidScript({ costUsd: 0.08 }), w, log, 0.06);
  assert.equal(record.costUsd, 0.08, "the call settles at what it cost");
  assert.equal(w.ledger.runCalls(RUN_ID)[0]?.costUsd, 0.08);
  const [hold, ...more] = readHolds(w.stateDir);
  assert.equal(more.length, 0);
  assert.equal(hold?.reason, "cap-broken");
  assert.equal(hold?.cap, "run");
  assert.equal(hold?.capUsd, 0.06);
  assert.equal(hold?.spentUsd, 0.08);
  assert.equal(hold?.route, ROUTE);
  assert.equal(hold?.provider, "scripted");
  assert.equal(hold?.runId, RUN_ID);
  assert.equal(hold?.ledgerUsd, CEILING);
  assert.equal(hold?.providerUsd, 0.08);
  assert.ok(Math.abs((hold?.gapUsd ?? 0) - 0.03) < 1e-9);
  assert.ok(hold?.why);
  assert.ok(log.join("\n").startsWith(`spend hold ${hold?.id}`));
  assert.throws(() => assertNoOpenHold(w.settings), /spend hold/);
  assertNoOpenHold({ ...w.settings, spend: { acknowledgedHolds: [hold!.id] } });
});

test("a settle above the route's estimate that breaks the daily limit holds with cap daily", async () => {
  const w = await world();
  w.settings.caps.dailyUsd = 0.06;
  const ledger = SpendLedger.fromSettings(w.settings, { env: {} });
  await still(paidScript({ costUsd: 0.08 }), { ...w, ledger });
  const [hold] = readHolds(w.stateDir);
  assert.deepEqual([hold?.reason, capped(hold)?.cap], ["cap-broken", "daily"]);
});

test("a free call above its route's estimate holds nothing", async () => {
  const w = await world();
  const script = paidScript({ costUsd: 0.08 });
  delete script.paid;
  const { configured } = await still(script, w);
  assert.equal(configured.provider.billing.paid, false);
  assert.equal(existsSync(join(w.stateDir, HOLDS_FILE)), false);
});

test("an estimate under the ceiling lowers the reservation; declared settles at it", async () => {
  const w = await world();
  const script = paidScript({
    settle: "declared",
    estimate: (request, kind) => {
      script.estimates++;
      assert.equal(kind, "image");
      assert.equal((request as { prompt: string }).prompt, "a lantern");
      return 0.01;
    },
  });
  const { record } = await still(script, w);
  assert.equal(script.estimates, 1);
  const [call] = w.ledger.entries();
  assert.equal(call?.amountUsd, 0.01, "reserves the lower of the estimate and the ceiling");
  assert.equal(call?.costUsd, 0.01);
  assert.equal(record.costUsd, 0.01);
});

test("an estimate above the ceiling refuses the call before spend, naming the route", async () => {
  const w = await world();
  const script = paidScript({
    estimate: () => {
      script.estimates++;
      return 0.09;
    },
  });
  const error = await still(script, w).then(
    () => assert.fail("the call was made"),
    (e: unknown) => e,
  );
  assert.ok(error instanceof EstimateAboveCeilingError);
  assert.ok(error instanceof BudgetExceededError);
  assert.equal(error.route, ROUTE);
  assert.match(error.message, new RegExp(`route ${ROUTE}`));
  assert.match(error.message, /routes\.still\.estimatedCostUsd/);
  assert.equal(errorOutcome(error).exitCode, 3);
  assert.equal(script.images, 0, "the provider was not called");
  assert.deepEqual(w.ledger.runCalls(RUN_ID), [], "nothing was reserved");
});

test("the estimate is asked only after the spend is confirmed", async () => {
  const w = await world();
  const script = paidScript({
    estimate: () => {
      script.estimates++;
      return 0.01;
    },
  });
  const configured = createProvider(
    "scripted",
    { limit: { kind: "prepaid", usd: 100 } },
    { script },
  );
  const caller = new Caller({
    provider: configured.provider,
    providerName: "scripted",
    budget: new Budget(5, w.ledger),
    routes: {
      still: { provider: "scripted", model: "m-1", estimatedCostUsd: CEILING },
    } as unknown as Routes,
  });
  await assert.rejects(
    withRunScope({ journal: new Journal(w.runDir, RUN_ID) }, () =>
      caller.image("still", "a lantern", []),
    ),
    /no confirmed spend/,
  );
  assert.equal(script.estimates, 0);
});

/** One paid `vision` call on the gateway's default vision route, served by the scripted adapter. */
async function visionCall(
  costUsd: number,
  w: Awaited<ReturnType<typeof world>>,
  run: (caller: Caller) => Promise<unknown>,
  route: Routes["vision"] = defaultRoutes.vision,
) {
  const requests: VisionRequest[] = [];
  const script = paidScript({
    vision(request: VisionRequest) {
      requests.push(request);
      return { text: '{"families":[{"name":"walk","frames":[1,2,3,4,5,6]}]}', costUsd };
    },
  });
  const configured = createProvider(
    "scripted",
    { limit: { kind: "prepaid", usd: 100 } },
    { script },
  );
  const caller = new Caller({
    provider: configured.provider,
    providerName: "scripted",
    budget: new Budget(5, w.ledger),
    routes: { vision: { ...route, provider: "scripted" } } as unknown as Routes,
  });
  await withRunScope({ journal: new Journal(w.runDir, RUN_ID), clearance }, () => run(caller));
  return { request: requests[0]!, record: caller.records[0]! };
}

const contact = { role: "contact sheet", path: "c.png", ...PNG, sha256: "c" };
const turnaround = { role: "turnaround", path: "t.png", ...PNG, sha256: "t" };

test("a grouping proposal is capped and forecast from what it sends, so its measured cost holds nothing", async () => {
  // The costliest grouping proposal a live run measured on a six-frame sheet.
  const w = await world();
  const { request, record } = await visionCall(0.022587, w, (caller) =>
    proposeGrouping(caller, contact, [turnaround], {
      frameIds: [1, 2, 3, 4, 5, 6],
      subject: "courier",
      hints: ["walk"],
      referenceRoles: ["turnaround"],
    }),
  );
  assert.equal(request.maxOutputTokens, GROUPING_MAX_OUTPUT_TOKENS);
  assert.equal(record.parameters["maxOutputTokens"], GROUPING_MAX_OUTPUT_TOKENS);
  assert.equal(record.costUsd, 0.022587);
  assert.equal(existsSync(join(w.stateDir, HOLDS_FILE)), false);
  // Its forecast is what it sent and the most it can return, at the route's token prices.
  const prices = defaultRoutes.vision.tokenPricing!;
  const forecast =
    ((Buffer.byteLength(request.prompt) + 2 * prices.imageTokens) * prices.inputUsdPerMillion +
      GROUPING_MAX_OUTPUT_TOKENS * prices.outputUsdPerMillion) /
    1e6;
  assert.ok(Math.abs((w.ledger.runCalls(RUN_ID)[0]?.ceilingUsd ?? 0) - forecast) < 1e-9);
});

test("a vision QA call keeps its route's flat estimate and sends no output cap", async () => {
  const w = await world();
  const { request } = await visionCall(0.0319, w, (caller) =>
    caller.vision("vision", "is it good?", [contact]),
  );
  assert.equal(w.ledger.runCalls(RUN_ID)[0]?.costUsd, 0.0319);
  assert.equal(request.maxOutputTokens, undefined);
  assert.equal(request.model, "google/gemini-3-flash");
  assert.equal(defaultRoutes.vision.estimatedCostUsd, 0.032);
  assert.equal(w.ledger.runCalls(RUN_ID)[0]?.ceilingUsd, defaultRoutes.vision.estimatedCostUsd);
  assert.equal(existsSync(join(w.stateDir, HOLDS_FILE)), false, "within the caps it holds nothing");
});

test("a grouping proposal on a vision route without token prices sends no cap and is forecast at the route's estimate", async () => {
  // A local openai-compatible server, or an override that changes the pair, carries no prices.
  const { tokenPricing: _prices, ...unpriced } = defaultRoutes.vision;
  const w = await world();
  const { request } = await visionCall(
    0.001,
    w,
    (caller) =>
      proposeGrouping(caller, contact, [turnaround], {
        frameIds: [1, 2, 3, 4, 5, 6],
        subject: "courier",
        hints: ["walk"],
        referenceRoles: ["turnaround"],
      }),
    unpriced,
  );
  assert.equal(request.maxOutputTokens, undefined);
  assert.equal(w.ledger.runCalls(RUN_ID)[0]?.ceilingUsd, defaultRoutes.vision.estimatedCostUsd);
});
