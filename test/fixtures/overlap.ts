import type { ScriptedProvider } from "../../src/gateway/scripted.ts";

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

/**
 * Shows a scripted provider's calls overlapping (#879): the first `count` calls of `method` that
 * `only` accepts are answered as usual, then wait until all `count` are in flight, and finish last
 * first. A caller that makes them one at a time never gets past the first (its test times out); a
 * concurrent one sees them finish in reverse order, so its verdicts and records must not depend on
 * the order calls finish in. Later calls pass straight through.
 */
type Method = "decide" | "analyzeImages" | "generateImage";

export function overlapCalls<M extends Method>(
  provider: ScriptedProvider,
  method: M,
  count: number,
  only: (request: Parameters<ScriptedProvider[M]>[0]) => boolean = () => true,
): { readonly held: number } {
  const original = provider[method].bind(provider) as (request: unknown) => Promise<unknown>;
  const waiting: Array<() => void> = [];
  let held = 0;
  (provider as unknown as Record<Method, (request: unknown) => Promise<unknown>>)[method] = async (
    request,
  ) => {
    const answer = await original(request);
    if (held >= count || !only(request as Parameters<ScriptedProvider[M]>[0])) return answer;
    held++;
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
      if (waiting.length === count) for (const open of waiting.reverse()) open();
    });
    return answer;
  };
  return {
    get held() {
      return held;
    },
  };
}

/** Fails a test that waits for overlapping calls a serial caller never makes, instead of hanging. */
export const OVERLAP_TIMEOUT = { timeout: 20_000 };
