import "../fixtures/env.ts";
import { cleared } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget, BudgetExceededError } from "../../src/budget.ts";
import { Caller, collectCalls } from "../../src/calls.ts";
import { runConcurrently } from "../../src/concurrent.ts";
import { InputError } from "../../src/errors.ts";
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

/** A caller on a scripted provider whose image calls wait at the gate before answering. */
function gatedCaller(
  gate: ReturnType<typeof gates>,
  estimatedCostUsd: number,
  capUsd: number,
  ledger?: SpendLedger,
) {
  const provider = new ScriptedProvider(
    {
      ...(ledger !== undefined && { paid: true }),
      image: () => ({
        images: [{ mediaType: "image/png", bytes: new Uint8Array([1]) }],
        costUsd: estimatedCostUsd,
      }),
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
  return { budget, caller: new Caller({ provider, providerName: "t", budget, routes }) };
}

test("concurrent calls through one budget never book past its cap", async () => {
  const gate = gates();
  const { budget, caller } = gatedCaller(gate, 0.3, 1);
  const run = runConcurrently(
    Array.from(
      { length: 5 },
      (_, i) => () =>
        caller.image("still", `call ${i}`, []).then(
          () => "ok",
          (error: unknown) => error,
        ),
    ),
  );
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
    const run = runConcurrently(
      Array.from(
        { length: 5 },
        (_, i) => () =>
          caller.image("still", `call ${i}`, []).then(
            () => "ok",
            (error: unknown) => error,
          ),
      ),
    );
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

test("results come back in input order even when the tasks finish in another", async () => {
  const gate = gates();
  const run = runConcurrently(
    ["a", "b", "c"].map((name) => async () => {
      await gate.wait();
      return name;
    }),
  );
  await gate.arrived(3);
  for (const i of [1, 2, 0]) gate.release(i);
  assert.deepEqual(await run, ["a", "b", "c"]);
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

test("a task's failure starts no further task, lets the started ones finish, and is the error thrown", async () => {
  const gate = gates();
  const started: number[] = [];
  const failure = new Error("fatal");
  const task = (n: number) => async () => {
    started.push(n);
    await gate.wait();
    if (n === 0) throw failure;
    return n;
  };
  const run = runConcurrently([0, 1, 2, 3].map(task), { limit: 2 });
  const settled = run.then(
    () => undefined,
    (error: unknown) => error,
  );
  await gate.arrived(2);
  gate.release(0);
  gate.release(1);
  assert.equal(await settled, failure);
  assert.deepEqual(started, [0, 1]);
});

test("a limit that is not a positive integer is refused before any task starts", async () => {
  let started = 0;
  const tasks = [async () => ++started];
  for (const limit of [0, -1, 1.5, Number.NaN]) {
    await assert.rejects(runConcurrently(tasks, { limit }), InputError);
  }
  assert.equal(started, 0);
});
