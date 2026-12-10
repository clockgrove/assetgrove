import { AsyncLocalStorage } from "node:async_hooks";
import { ConcurrentStopError, InputError } from "./errors.ts";

/** How `runConcurrently` runs its tasks. */
export interface ConcurrentOptions {
  /**
   * The most tasks running at once: a positive integer. Unset, every task starts at once: no
   * provider rate limit has been measured, so no pool cap is set (docs/decisions.md, #877).
   */
  limit?: number;
}

/**
 * The stop signal of the `runConcurrently` a call is made in, chained to every enclosing one: a
 * helper nested in a task stops when the outer helper does.
 */
const stopping = new AsyncLocalStorage<AbortSignal>();

/**
 * Throws a `ConcurrentStopError` (its `cause` the first error) once a task of the
 * `runConcurrently` this runs in, or of any enclosing one, has failed. `Caller` calls it right
 * before every reservation, so no paid call starts after a fatal error, not even a later call of a
 * task already running. The refusal is not a `ProviderError`, so a task that tolerates its own
 * call's provider failure does not swallow it.
 */
export function throwIfStopped(): void {
  const signal = stopping.getStore();
  if (signal?.aborted) throw new ConcurrentStopError(signal.reason);
}

/**
 * Runs independent tasks concurrently and returns their results in input order (#877).
 *
 * A task makes its paid calls through a `Caller` (src/calls.ts), so each call reserves against the
 * run's Budget and the spend ledger before it is sent, one request per reservation, whatever runs
 * beside it. A task takes its call records with `collectCalls`, never from the shared `Caller`'s
 * last record.
 *
 * Any task's rejection is fatal: no task starts after it, and no call a running task makes after it
 * reserves or reaches its provider: it is refused with a `ConcurrentStopError` (`throwIfStopped`;
 * the task's `signal` is aborted with that error, for work that is not a `Caller` call). The tasks
 * already started are awaited so their reservations settle and their records land, and that first
 * error is thrown. A task that tolerates a failure of its own call (an unscored candidate) catches
 * that call's `ProviderError` and returns a value instead; it lets a `ConcurrentStopError` through.
 * A `runConcurrently` inside a task stops with the outer one: it starts no task after the outer
 * failure and throws a `ConcurrentStopError`.
 */
export async function runConcurrently<T>(
  tasks: ReadonlyArray<(signal: AbortSignal) => Promise<T>>,
  options: ConcurrentOptions = {},
): Promise<T[]> {
  const { limit } = options;
  if (limit !== undefined && !(Number.isSafeInteger(limit) && limit > 0))
    throw new InputError(`the concurrency limit must be a positive integer, not ${String(limit)}`);
  const results: T[] = new Array(tasks.length);
  const outer = stopping.getStore();
  const stop = new AbortController();
  // This helper's tasks stop on their own first failure and on any enclosing helper's.
  const signal = outer === undefined ? stop.signal : AbortSignal.any([outer, stop.signal]);
  let next = 0;
  // Each lane takes the next unstarted task until none is left or a task has failed.
  const lane = async (): Promise<void> => {
    while (!signal.aborted && next < tasks.length) {
      const task = tasks[next] as (signal: AbortSignal) => Promise<T>;
      const index = next++;
      try {
        results[index] = await stopping.run(signal, () => task(signal));
      } catch (error) {
        if (!signal.aborted) stop.abort(error);
      }
    }
  };
  const lanes = Math.min(limit ?? tasks.length, tasks.length);
  await Promise.all(Array.from({ length: lanes }, lane));
  if (stop.signal.aborted) throw stop.signal.reason;
  if (signal.aborted) throw new ConcurrentStopError(signal.reason);
  return results;
}
