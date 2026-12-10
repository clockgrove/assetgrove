import { InputError } from "./errors.ts";

/** How `runConcurrently` runs its tasks. */
export interface ConcurrentOptions {
  /**
   * The most tasks running at once: a positive integer. Unset, every task starts at once: no
   * provider rate limit has been measured, so no pool cap is set (docs/decisions.md, #877).
   */
  limit?: number;
}

/**
 * Runs independent tasks concurrently and returns their results in input order (#877).
 *
 * A task makes its paid calls through a `Caller` (src/calls.ts), so each call reserves against the
 * run's Budget and the spend ledger before it is sent, one request per reservation, whatever runs
 * beside it. A task takes its call records with `collectCalls`, never from the shared `Caller`'s
 * last record.
 *
 * Any task's rejection is fatal: no task starts after it, the tasks already started are awaited so
 * their reservations settle and their records land, and that first error is thrown. A task that
 * tolerates a failure (an unscored candidate) catches it and returns a value instead.
 */
export async function runConcurrently<T>(
  tasks: ReadonlyArray<() => Promise<T>>,
  options: ConcurrentOptions = {},
): Promise<T[]> {
  const { limit } = options;
  if (limit !== undefined && !(Number.isSafeInteger(limit) && limit > 0))
    throw new InputError(`the concurrency limit must be a positive integer, not ${String(limit)}`);
  const results: T[] = new Array(tasks.length);
  let next = 0;
  let failure: { error: unknown } | undefined;
  // Each lane takes the next unstarted task until none is left or a task has failed.
  const lane = async (): Promise<void> => {
    while (failure === undefined && next < tasks.length) {
      const index = next++;
      try {
        results[index] = await (tasks[index] as () => Promise<T>)();
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  const lanes = Math.min(limit ?? tasks.length, tasks.length);
  await Promise.all(Array.from({ length: lanes }, lane));
  if (failure !== undefined) throw failure.error;
  return results;
}
