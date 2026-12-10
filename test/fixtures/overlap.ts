import assert from "node:assert/strict";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { defaultRoutes } from "../../src/routes.ts";
import type { Routes } from "../../src/routes.ts";
import type { CallRecord } from "../../src/types.ts";

/**
 * Shows provider calls overlap without a sleep: after `overlap.expect(n)`, each call `hold` wraps
 * waits until n are in flight, then they finish in reverse order. A serial command never reaches
 * n, so its test times out. `peak` is the most held at once; later calls pass straight through.
 */
let wanted = 0;
let waiting: Array<() => void> = [];
export const overlap = {
  peak: 0,
  expect(count: number): void {
    [wanted, waiting, overlap.peak] = [count, [], 0];
  },
};

export const hold =
  <A extends unknown[], R>(answer: (...args: A) => R) =>
  async (...args: A): Promise<R> => {
    if (wanted > 0) {
      const opened = new Promise<void>((resolve) => waiting.push(resolve));
      overlap.peak = Math.max(overlap.peak, waiting.length);
      if (--wanted === 0) for (const open of [...waiting].reverse()) open();
      await opened;
    }
    return answer(...args);
  };

type Only = (request: { prompt: string }) => boolean;
export const OVERLAP_TIMEOUT = { timeout: 20_000 };

/**
 * Holds the first `count` answered calls of `method` that `only` accepts until all are in flight,
 * then releases them last first (#879): a serial caller times out; a concurrent one finishes them in reverse.
 */
export function overlapCalls(
  provider: ScriptedProvider,
  method: "decide" | "analyzeImages",
  count: number,
  only: Only = () => true,
): { held: number } {
  const original = provider[method].bind(provider) as (request: unknown) => Promise<unknown>;
  const waiting: Array<() => void> = [];
  const state = { held: 0 };
  const held = async (request: { prompt: string }) => {
    const answer = await original(request);
    if (state.held >= count || !only(request)) return answer;
    state.held++;
    await new Promise<void>((open) => {
      if (waiting.push(open) === count) for (const next of waiting.reverse()) next();
    });
    return answer;
  };
  Object.assign(provider, { [method]: held });
  return state;
}

/** A caller on a scripted provider whose `decide` answers `answer(index)`, its first `n` overlapping. */
export function overlapCaller(answer: (i: number) => unknown, n: number, routes?: Partial<Routes>) {
  const decide = (_: unknown, i: number) => ({ answer: answer(i) });
  const provider = new ScriptedProvider({ decide } as never);
  const overlap = overlapCalls(provider, "decide", n);
  const budget = new Budget(5);
  const call = new Caller({ provider, budget, routes: { ...defaultRoutes, ...routes } as Routes });
  return { provider, call, overlap };
}

/** The calls overlapped, each asks at most one question, and `records` keep the order they were sent in. */
export function assertSerialOrder(
  provider: ScriptedProvider,
  records: readonly CallRecord[],
  overlap: { held: number },
  count: number,
  only: Only = () => true,
): void {
  assert.equal(overlap.held, count);
  const sent = provider.calls.flatMap((c) =>
    (c.kind === "decide" || c.kind === "vision") && only(c.request) ? [c.request] : [],
  );
  for (const r of sent) assert.ok(!("question" in r) || !Array.isArray(r.question));
  const asked = new Set(sent.map((r) => r.prompt));
  const recorded = records.flatMap((r) => (asked.has(r.prompt) ? [r.prompt] : []));
  const prompts = sent.map((r) => r.prompt);
  assert.deepEqual(recorded, prompts);
}
