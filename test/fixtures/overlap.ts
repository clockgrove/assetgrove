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
