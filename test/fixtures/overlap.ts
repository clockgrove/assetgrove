import assert from "node:assert/strict";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { defaultRoutes, type Routes } from "../../src/routes.ts";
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
type Method = "decide" | "analyzeImages";
type P = ScriptedProvider;
type Records = readonly CallRecord[];
type Held = { held: number };
const all: Only = () => true;
// A hang (calls that never overlap) never ends, so this only has to outlast the slowest runner:
// look-dev's groom-and-markings test takes ~8 s on Linux and passed 20 s on a loaded Windows one.
export const OVERLAP_TIMEOUT = { timeout: 60_000 };
// Holds the first `count` answered calls of `method` that `only` accepts until all are in flight,
// then releases them last first (#879): a serial caller times out; a concurrent one does not.
export function overlapCalls(p: ScriptedProvider, method: Method, count: number, only?: Only) {
  const original = p[method].bind(p) as (request: unknown) => Promise<unknown>;
  const [waiting, state]: [Array<() => void>, Held] = [[], { held: 0 }];
  const held = async (request: { prompt: string }) => {
    const answer = await original(request);
    if (state.held >= count || (only && !only(request))) return answer;
    state.held++;
    await new Promise<void>((open) => {
      if (waiting.push(open) === count) for (const next of waiting.reverse()) next();
    });
    return answer;
  };
  Object.assign(p, { [method]: held });
  return state;
}
/** A caller on a scripted provider whose `decide` answers `answer(index)`, its first `n` overlapping. */
export function overlapCaller(answer: (i: number) => unknown, n: number, routes?: Partial<Routes>) {
  const decide = (_: unknown, i: number) => ({ answer: answer(i) });
  const provider = new ScriptedProvider({ decide } as never);
  const overlap = overlapCalls(provider, "decide", n);
  const all = { ...defaultRoutes, ...routes } as Routes;
  const call = new Caller({ provider, budget: new Budget(5), routes: all });
  return { provider, call, overlap };
}
/** The calls overlapped, each asks at most one question, and `rs` keep the order they were sent in. */
export function assertSerialOrder(p: P, rs: Records, o: Held, count: number, only = all) {
  assert.equal(o.held, count);
  const sent = p.calls.flatMap((c) =>
    (c.kind === "decide" || c.kind === "vision") && only(c.request) ? [c.request] : [],
  );
  for (const r of sent) assert.ok(!("question" in r) || !Array.isArray(r.question));
  const prompts = sent.map((r) => r.prompt);
  const recorded = rs.flatMap((r) => (prompts.includes(r.prompt) ? [r.prompt] : []));
  assert.deepEqual(recorded, prompts);
}

/**
 * Wraps `target[method]` (a scripted provider's `generateImage`, say) so calls in flight together
 * finish in reverse order (#878): each waits fewer event-loop turns the later it starts. `peak` is
 * the most in flight at once (1 for a serial loop); `started` counts the calls.
 */
export function overlapPeak<T extends object>(target: T, method: keyof T, turns = 20) {
  const seen = { peak: 0, started: 0 };
  let inFlight = 0;
  const original = (target[method] as (...args: unknown[]) => Promise<unknown>).bind(target);
  Object.assign(target, {
    [method]: async (...args: unknown[]) => {
      const order = seen.started++;
      seen.peak = Math.max(seen.peak, ++inFlight);
      try {
        for (let i = Math.max(1, turns - order); i > 0; i--)
          await new Promise((resolve) => setImmediate(resolve));
        return await original(...args);
      } finally {
        inFlight--;
      }
    },
  });
  return seen;
}

/** `generateImage`'s nth call (from 1) first waits `waits[n]` ms; call `fail` then throws `error`. */
export function failImageCall(
  p: ScriptedProvider,
  fail: number,
  error: Error,
  waits: number[] = [],
) {
  const generate = p.generateImage.bind(p);
  let sent = 0;
  p.generateImage = async (request) => {
    const n = ++sent;
    await new Promise((resolve) => setTimeout(resolve, waits[n] ?? 0));
    if (n === fail) throw error;
    return generate(request);
  };
}
