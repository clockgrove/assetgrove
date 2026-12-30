import "../fixtures/env.ts";
import { cleared } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget, BudgetExceededError } from "../../src/budget.ts";
import { Caller, collectCalls } from "../../src/calls.ts";
import { runConcurrently } from "../../src/concurrent.ts";
import { ProviderError } from "../../src/errors.ts";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { defaultRoutes } from "../../src/routes.ts";
import type { Route } from "../../src/routes.ts";
import { DEFAULT_CAPS } from "../../src/settings.ts";
import { SpendLedger, SpendLimitError } from "../../src/spend.ts";
import type { CallRecord } from "../../src/types.ts";

/**
 * Calls that wait at `wait()` until the test opens them, in any order. Waiting on the gate never
 * hangs: past `deadlineMs` it opens every call and throws, naming how many calls arrived.
 */
function gates(deadlineMs = 5000) {
  const open: Array<() => void> = [];
  const released = new Set<number>();
  let notify: (() => void) | undefined;
  const release = (index: number) => {
    released.add(index);
    open[index]?.();
  };
  /** `promise`, or past the deadline every call opened and an error naming `why`. */
  const within = async <T>(promise: Promise<T>, why: () => string): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const message = `${why()} after ${deadlineMs} ms: ${open.length} calls arrived at the gate, ${open.length - released.size} left waiting`;
        open.forEach((_, i) => release(i));
        reject(new Error(message));
      }, deadlineMs);
    });
    try {
      return await Promise.race([promise, late]);
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    wait: () =>
      new Promise<void>((resolve) => {
        open.push(resolve);
        notify?.();
      }),
    /** Resolves once `count` calls are waiting. */
    async arrived(count: number) {
      const enough = (async () => {
        while (open.length < count) await new Promise<void>((resolve) => (notify = resolve));
        notify = undefined;
      })();
      await within(enough, () => `expected ${count} calls`);
    },
    /** `run`'s result, once it settles with no call left waiting at the gate. */
    settled: <T>(run: Promise<T>) => within(run, () => "the run did not settle"),
    release,
    get waiting() {
      return open.length;
    },
  };
}

/**
 * `route` with a flat estimate: without an image model or token prices to forecast from, each call
 * reserves exactly `estimatedCostUsd`.
 */
function flatRoute(route: Route, estimatedCostUsd: number): Route {
  const { imagePricing: _p, imageModel: _m, ...flat } = route;
  return { ...flat, estimatedCostUsd };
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
  still: Route = defaultRoutes["still"]!,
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
  const routes = { ...defaultRoutes, still: flatRoute(still, estimatedCostUsd) };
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
  const results = await gate.settled(run);
  assert.equal(results.filter((r) => r === "ok").length, 3);
  assert.equal(results.filter((r) => r instanceof BudgetExceededError).length, 2);
  assert.equal(gate.waiting, 3);
  assert.ok(budget.spentUsd <= 1 && Math.abs(budget.reservedUsd) < 1e-9);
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
    const results = await gate.settled(run);
    assert.equal(results.filter((r) => r === "ok").length, 3);
    assert.equal(results.filter((r) => r instanceof SpendLimitError).length, 2);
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

test("after a fatal error neither a nested runConcurrently nor a call awaiting its estimate reserves", async () => {
  for (const nested of [true, false]) {
    const gate = gates();
    const { budget, caller, provider } = gatedCaller(gate, 0.1, 5);
    const { promise: gone, resolve: go } = Promise.withResolvers<void>();
    // The second task waits for the failure: in a nested helper's start, or in its call's estimate.
    const estimate = async (r: { prompt: string }) =>
      r.prompt === "fail" ? 0.1 : gone.then(() => 0.1);
    if (!nested) Object.assign(provider, { estimate });
    const second = async () => {
      if (!nested) return void (await caller.image("still", "call 1", []));
      await gone;
      await runConcurrently([0, 1].map((i) => () => caller.image("still", `inner ${i}`, [])));
    };
    const first = async () => void (await caller.image("still", "fail", []));
    const settled = runConcurrently([first, second]).catch((e: unknown) => e);
    await gate.arrived(1);
    gate.release(0);
    await new Promise(setImmediate);
    go();
    for (let i = 0; i < 5; i++) await new Promise(setImmediate);
    assert.equal(gate.waiting, 1);
    assert.ok((await settled) instanceof ProviderError);
    assert.ok(Math.abs(budget.spentUsd - 0.1) < 1e-9 && Math.abs(budget.reservedUsd) < 1e-9);
  }
});
