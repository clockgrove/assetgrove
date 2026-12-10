import "../fixtures/env.ts";
import { cleared } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget, BudgetExceededError } from "../../src/budget.ts";
import { Caller, collectCalls } from "../../src/calls.ts";
import { runConcurrently } from "../../src/concurrent.ts";
import { ConcurrentStopError, InputError, ProviderError } from "../../src/errors.ts";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { DEFAULT_CAPS } from "../../src/settings.ts";
import { SpendLedger, SpendLimitError } from "../../src/spend.ts";
import type { CallRecord } from "../../src/types.ts";

/** Calls that wait at `wait()` until the test opens them, in any order. */
function gates() {
  const open: Array<() => void> = [];
  let notify: (() => void) | undefined;
  return {
    wait: () =>
      new Promise<void>((resolve) => {
        open.push(resolve);
        notify?.();
      }),
    /** Resolves once `count` calls are waiting. */
    async arrived(count: number) {
      while (open.length < count) await new Promise<void>((resolve) => (notify = resolve));
      notify = undefined;
    },
    release: (index: number) => open[index]?.(),
    get waiting() {
      return open.length;
    },
  };
}

/**
 * A caller on a scripted provider whose image calls wait at the gate before answering. An image's
 * one byte is the number its prompt ends with; the prompt `fail` throws.
 */
function gatedCaller(
  gate: ReturnType<typeof gates>,
  estimatedCostUsd: number,
  capUsd: number,
  ledger?: SpendLedger,
) {
  const provider = new ScriptedProvider(
    {
      ...(ledger !== undefined && { paid: true }),
      image: ({ prompt }: { prompt: string }) => {
        if (prompt === "fail") throw new Error("fatal");
        const bytes = new Uint8Array([Number(prompt.split(" ").at(-1))]);
        return { images: [{ mediaType: "image/png", bytes }], costUsd: estimatedCostUsd };
      },
      vision: () => ({ text: "", costUsd: 0 }),
    } as never,
    { providerId: "t", limit: { kind: "prepaid", usd: 100 } },
  );
  const generate = provider.generateImage.bind(provider);
  provider.generateImage = async (request) => {
    await gate.wait();
    return generate(request);
  };
  const budget = new Budget(capUsd, ledger);
  const routes = { ...defaultRoutes, still: { ...defaultRoutes["still"]!, estimatedCostUsd } };
  return { budget, provider, caller: new Caller({ provider, providerName: "t", budget, routes }) };
}

/** Five concurrent image calls, each answering "ok" or the error it threw. */
const fiveCalls = (caller: Caller) =>
  runConcurrently(
    [0, 1, 2, 3, 4].map(
      (i) => () =>
        caller.image("still", `call ${i}`, []).then(
          () => "ok",
          (e: unknown) => e,
        ),
    ),
  );

test("concurrent calls through one budget never book past its cap", async () => {
  const gate = gates();
  const { budget, caller } = gatedCaller(gate, 0.3, 1);
  const run = fiveCalls(caller);
  await gate.arrived(3);
  assert.ok(budget.spentUsd + budget.reservedUsd <= 1);
  for (let i = 0; i < 3; i++) gate.release(i);
  const results = await run;
  assert.equal(results.filter((r) => r === "ok").length, 3);
  assert.equal(results.filter((r) => r instanceof BudgetExceededError).length, 2);
  assert.equal(gate.waiting, 3);
  assert.ok(budget.spentUsd <= 1);
  assert.ok(Math.abs(budget.reservedUsd) < 1e-9);
});

test("concurrent paid calls never book past the spend ledger's cap", () =>
  cleared(async () => {
    const dir = await mkdtemp(join(tmpdir(), "assetgrove-concurrent-"));
    const ledger = SpendLedger.fromSettings({
      stateDir: dir,
      caps: { ...DEFAULT_CAPS, dailyUsd: 1 },
    });
    const gate = gates();
    const { caller } = gatedCaller(gate, 0.3, 5, ledger);
    const run = fiveCalls(caller);
    await gate.arrived(3);
    for (let i = 0; i < 3; i++) gate.release(i);
    const results = await run;
    assert.equal(results.filter((r) => r === "ok").length, 3);
    assert.equal(results.filter((r) => r instanceof SpendLimitError).length, 2);
    assert.equal(gate.waiting, 3);
    const daily = ledger.status().limits.find((l) => l.limit === "daily");
    assert.ok(Math.abs((daily?.spentUsd ?? 0) - 0.9) < 1e-9);
  }));

test("each concurrent call gets its own record from a shared caller, whatever order they finish in", async () => {
  const gate = gates();
  const { caller } = gatedCaller(gate, 0.1, 5);
  const mine: CallRecord[][] = [[], [], []];
  const run = runConcurrently(
    mine.map((into, i) => () => collectCalls(into, () => caller.image("still", `call ${i}`, []))),
  );
  await gate.arrived(3);
  for (const i of [2, 0, 1]) gate.release(i);
  await run;
  assert.deepEqual(
    mine.map((records) => records.map((r) => r.prompt)),
    [["call 0"], ["call 1"], ["call 2"]],
  );
  assert.equal(new Set(mine.flat().map((r) => r.requestId)).size, 3);
  assert.equal(caller.records.length, 3);
});

test("scripted calls' results come back in input order when they finish in another", async () => {
  const gate = gates();
  const { caller } = gatedCaller(gate, 0.1, 5);
  const run = runConcurrently(
    [0, 1, 2, 3].map((i) => () => caller.image("still", `call ${i}`, [])),
  );
  await gate.arrived(4);
  for (const i of [2, 0, 3, 1]) gate.release(i);
  assert.deepEqual(
    (await run).map((image) => image.bytes[0]),
    [0, 1, 2, 3],
  );
});

test("the limit caps the tasks in flight and every task still runs", async () => {
  const gate = gates();
  let inFlight = 0;
  let most = 0;
  const run = runConcurrently(
    [0, 1, 2, 3, 4].map((n) => async () => {
      most = Math.max(most, ++inFlight);
      await gate.wait();
      inFlight--;
      return n;
    }),
    { limit: 2 },
  );
  await gate.arrived(2);
  assert.equal(gate.waiting, 2);
  for (let i = 0; i < 5; i++) {
    await gate.arrived(i + 1);
    gate.release(i);
  }
  assert.deepEqual(await run, [0, 1, 2, 3, 4]);
  assert.equal(most, 2);
});

test("a fatal scripted call starts no further call, in a new task or a running one, and is the error thrown", async () => {
  const gate = gates();
  const { budget, caller } = gatedCaller(gate, 0.1, 5);
  // Each task makes two paid calls; task 0's first call fails.
  const task = (i: number) => async () => {
    await caller.image("still", i === 0 ? "fail" : `call ${i}`, []);
    return caller.image("still", `call ${i}`, []);
  };
  const settled = runConcurrently([0, 1, 2, 3].map(task), { limit: 2 }).then(
    () => undefined,
    (error: unknown) => error,
  );
  await gate.arrived(2);
  gate.release(0);
  await new Promise(setImmediate);
  gate.release(1);
  await new Promise(setImmediate);
  // Task 1's second call and tasks 2 and 3 never reserved or reached the provider.
  assert.equal(gate.waiting, 2);
  const error = await settled;
  assert.ok(error instanceof ProviderError && /fatal/.test(error.message));
  assert.ok(Math.abs(budget.spentUsd - 0.2) < 1e-9);
  assert.ok(Math.abs(budget.reservedUsd) < 1e-9);
});

test("a running task that tolerates a ProviderError is refused with a ConcurrentStopError, and the helper throws the first error", async () => {
  const gate = gates();
  const { caller } = gatedCaller(gate, 0.1, 5);
  const caught: unknown[] = [];
  const task = (i: number) => async () => {
    await caller.image("still", i === 0 ? "fail" : `call ${i}`, []);
    // Like an unscored candidate: a ProviderError of this task's own call is tolerated.
    try {
      await caller.image("still", `again ${i}`, []);
      return "scored";
    } catch (error) {
      caught.push(error);
      if (!(error instanceof ProviderError)) throw error;
      return "unscored";
    }
  };
  const settled = runConcurrently([0, 1].map(task)).then(
    () => undefined,
    (error: unknown) => error,
  );
  await gate.arrived(2);
  gate.release(0);
  await new Promise(setImmediate);
  gate.release(1);
  const error = await settled;
  assert.ok(error instanceof ProviderError && /fatal/.test(error.message));
  assert.equal(caught.length, 1);
  assert.ok(caught[0] instanceof ConcurrentStopError && !(caught[0] instanceof ProviderError));
  assert.equal((caught[0] as Error).cause, error);
  assert.equal(gate.waiting, 2);
});

test("a runConcurrently nested in a task starts no call after the outer helper's fatal error", async () => {
  const gate = gates();
  const { budget, caller } = gatedCaller(gate, 0.1, 5);
  let release!: () => void;
  const outerFailed = new Promise<void>((resolve) => (release = resolve));
  const settled = runConcurrently([
    async () => {
      await caller.image("still", "fail", []);
    },
    async () => {
      await outerFailed;
      await runConcurrently([0, 1].map((i) => () => caller.image("still", `inner ${i}`, [])));
    },
  ]).then(
    () => undefined,
    (error: unknown) => error,
  );
  await gate.arrived(1);
  gate.release(0);
  await new Promise(setImmediate);
  release();
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
  const waiting = gate.waiting;
  // Without the stop the nested calls would wait at the gate: let them answer.
  gate.release(1);
  gate.release(2);
  const error = await settled;
  assert.ok(error instanceof ProviderError && /fatal/.test(error.message));
  // Only the failed call reached the provider; the nested calls never reserved.
  assert.equal(waiting, 1);
  assert.ok(Math.abs(budget.spentUsd - 0.1) < 1e-9);
  assert.ok(Math.abs(budget.reservedUsd) < 1e-9);
});

test("a call whose provider estimate is pending when a sibling fails does not reserve once it resolves", async () => {
  const gate = gates();
  const { budget, caller, provider } = gatedCaller(gate, 0.1, 5);
  let estimated!: () => void;
  const estimating = new Promise<void>((resolve) => (estimated = resolve));
  let asked = 0;
  (provider as { estimate?: () => Promise<number> }).estimate = async () => {
    if (++asked === 2) await estimating;
    return 0.1;
  };
  const settled = runConcurrently([
    () => caller.image("still", "fail", []),
    () => caller.image("still", "call 1", []),
  ]).then(
    () => undefined,
    (error: unknown) => error,
  );
  await gate.arrived(1);
  gate.release(0);
  await new Promise(setImmediate);
  estimated();
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
  const waiting = gate.waiting;
  gate.release(1);
  const error = await settled;
  assert.ok(error instanceof ProviderError && /fatal/.test(error.message));
  assert.equal(asked, 2);
  assert.equal(waiting, 1);
  assert.ok(Math.abs(budget.spentUsd - 0.1) < 1e-9);
  assert.ok(Math.abs(budget.reservedUsd) < 1e-9);
});

test("a limit that is not a positive integer is refused before any task starts", async () => {
  let started = 0;
  const tasks = [async () => ++started];
  for (const limit of [0, -1, 1.5, Number.NaN]) {
    await assert.rejects(runConcurrently(tasks, { limit }), InputError);
  }
  assert.equal(started, 0);
});
