import "../fixtures/env.ts";
import { cleared } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget, BudgetExceededError } from "../../src/budget.ts";
import { Caller, HeldCalls, collectCalls, concurrentCalls } from "../../src/calls.ts";
import { runConcurrently, throwIfStopped } from "../../src/concurrent.ts";
import {
  ConcurrentStopError,
  InputError,
  JobStoppedError,
  ProviderError,
} from "../../src/errors.ts";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { GATEWAY_MODEL_ROUTES, defaultRoutes } from "../../src/routes.ts";
import type { Route } from "../../src/routes.ts";
import { DEFAULT_CAPS } from "../../src/settings.ts";
import { SpendLedger, SpendLimitError } from "../../src/spend.ts";
import type { CallRecord } from "../../src/types.ts";

/**
 * Calls that wait at `wait()` until the test opens them, in any order. Waiting on the gate never
 * hangs: past `deadlineMs` it opens every call and throws, naming how many calls arrived (#996).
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
 * reserves exactly `estimatedCostUsd` (#915, #996).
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

test("the gated caller reserves exactly its flat estimate on the default and a second Gemini still route", async () => {
  for (const still of [
    defaultRoutes["still"]!,
    GATEWAY_MODEL_ROUTES["google/gemini-nano-banana-2.1"]!,
  ]) {
    const gate = gates();
    const { budget, caller } = gatedCaller(gate, 0.3, 5, undefined, still);
    const run = caller.image("still", "call 0", []);
    await gate.arrived(1);
    assert.equal(budget.reservedUsd, 0.3, still.model);
    gate.release(0);
    await gate.settled(run);
    assert.equal(budget.spentUsd, 0.3, still.model);
  }
});

test("a gate fails fast, naming how many calls arrived, when too few come or some are left waiting", async () => {
  const gate = gates(50);
  const { caller } = gatedCaller(gate, 0.1, 5);
  const run = runConcurrently([0, 1].map((i) => () => caller.image("still", `call ${i}`, [])));
  await assert.rejects(
    gate.arrived(3),
    /expected 3 calls after 50 ms: 2 calls arrived at the gate, 2 left waiting/,
  );
  await gate.settled(run);
  const left = gates(50);
  const held = gatedCaller(left, 0.1, 5).caller;
  const two = runConcurrently([0, 1].map((i) => () => held.image("still", `call ${i}`, [])));
  await left.arrived(2);
  left.release(0);
  await assert.rejects(
    left.settled(two),
    /did not settle after 50 ms: 2 calls arrived at the gate, 1 left waiting/,
  );
});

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
  // Each task makes two paid calls, the second tolerating a ProviderError; task 0's first fails.
  const refused: unknown[] = [];
  const task = (i: number) => async () => {
    await caller.image("still", i === 0 ? "fail" : `call ${i}`, []);
    return caller.image("still", `call ${i}`, []).catch((error: unknown) => {
      refused.push(error);
      if (!(error instanceof ProviderError)) throw error;
    });
  };
  const settled = runConcurrently([0, 1, 2, 3].map(task), { limit: 2 }).catch((e: unknown) => e);
  await gate.arrived(2);
  gate.release(0);
  await new Promise(setImmediate);
  gate.release(1);
  await new Promise(setImmediate);
  // Task 1's second call and tasks 2 and 3 never reserved or reached the provider.
  assert.equal(gate.waiting, 2);
  const error = await settled;
  assert.ok(error instanceof ProviderError && /fatal/.test(error.message));
  assert.ok(refused[0] instanceof ConcurrentStopError && refused[0].cause === error);
  assert.ok(Math.abs(budget.spentUsd - 0.2) < 1e-9 && Math.abs(budget.reservedUsd) < 1e-9);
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

test("a stopped job in a nested helper stops the enclosing one before its siblings settle", async () => {
  const { promise: held, resolve: settle } = Promise.withResolvers<void>();
  const { promise: thrown, resolve: threw } = Promise.withResolvers<void>();
  const stopped = new JobStoppedError("stopped: a job in an unknown state");
  let refused = false;
  const nested = () =>
    runConcurrently([
      async () => {
        threw();
        throw stopped;
      },
      () => held,
    ]);
  // Another candidate reaches its next paid call while the nested sibling is still in flight.
  const beside = async () => {
    await thrown;
    await new Promise(setImmediate);
    refused = (() => {
      try {
        throwIfStopped();
        return false;
      } catch (error) {
        return error instanceof ConcurrentStopError;
      }
    })();
    settle();
  };
  const error = await runConcurrently<unknown>([nested, beside]).catch((e: unknown) => e);
  assert.equal(error, stopped);
  assert.ok(refused, "no call starts beside a stopped job");
});

test("a limit that is not a positive integer is refused before any task starts", async () => {
  let started = 0;
  const tasks = [async () => ++started];
  for (const limit of [0, -1, 1.5, Number.NaN])
    await assert.rejects(runConcurrently(tasks, { limit }), InputError);
  assert.equal(started, 0);
});

test("concurrentCalls keeps records in input order, held calls until released", async () => {
  const gate = gates();
  const { caller } = gatedCaller(gate, 0.1, 5);
  const outer: CallRecord[] = [];
  const held = new HeldCalls();
  const early = held.run(() => caller.image("still", "call 3", []));
  const call = (i: number) => async () => {
    await caller.image("still", `call ${i}`, []);
    if (i === 2) held.release();
  };
  const run = collectCalls(outer, () => concurrentCalls([0, 1, 2].map(call)));
  await gate.arrived(4);
  for (const i of [3, 1, 0, 2]) gate.release(i);
  await Promise.all([early, run]);
  const prompts = [outer, caller.records].map((r) => r.map((c) => c.prompt).join());
  assert.deepEqual(prompts, Array(2).fill("call 0,call 1,call 2,call 3"));
});
