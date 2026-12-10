/**
 * Shows provider calls overlap without a sleep: `hold(answer)` wraps a scripted answer so each call
 * waits until `expect(n)`'s n calls are all in flight, then they finish in reverse order of
 * arrival. Calls made one at a time never reach n, so a serial command hangs and its test times
 * out. A call after the n held ones passes straight through.
 */
let wanted = 0;
let waiting: Array<() => void> = [];

/** The next `count` held calls wait for one another. `peak` is how many were in flight at once. */
export const overlap = {
  peak: 0,
  expect(count: number): void {
    wanted = count;
    waiting = [];
    overlap.peak = 0;
  },
};

/** Wraps a scripted answer so it is held as `overlap.expect` says. */
export function hold<A extends unknown[], R>(
  answer: (...args: A) => R,
): (...args: A) => Promise<R> {
  return async (...args: A) => {
    if (wanted > 0) {
      wanted--;
      const opened = new Promise<void>((resolve) => waiting.push(resolve));
      overlap.peak = Math.max(overlap.peak, waiting.length);
      if (wanted === 0) for (const open of [...waiting].reverse()) open();
      await opened;
    }
    return answer(...args);
  };
}
