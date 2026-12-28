import { AsyncLocalStorage } from "node:async_hooks";
import { ProviderError } from "./errors.ts";
import { currentRunScope } from "./runs/journal.ts";
import type { Reason } from "./types.ts";

// A route can serve checks and other work. Only calls inside a picture check may retry.
const checking = new AsyncLocalStorage<boolean>();

export function pictureCheck<T>(run: () => Promise<T>): Promise<T> {
  return checking.run(true, run);
}

export function inPictureCheck(): boolean {
  return checking.getStore() === true;
}

export function missingCheck(check: string, source: Reason["source"], error: unknown): Reason {
  if (!(error instanceof ProviderError)) throw error;
  return unanswered(check, source, error.message);
}

export function unanswered(check: string, source: Reason["source"], reason: string): Reason {
  const scope = currentRunScope();
  if (scope) scope.incompleteChecks = true;
  return { check, source, notMade: true, passed: false, reason };
}

/** With no pickable candidate, a missing answer means resume can still help. */
export function missingAnswer(run: { rejections?: { reasons: Reason[] }[] }): string | undefined {
  for (const candidate of run.rejections ?? []) {
    const missing = candidate.reasons.find((reason) => reason.notMade);
    if (missing) return missing.reason;
  }
  return undefined;
}

export function retryDelay(error: ProviderError, attempt: number): number | undefined {
  if (attempt >= 2 || !inPictureCheck()) return undefined;
  const status = error.status;
  const timeout =
    status === 408 ||
    /timed? ?out|ETIMEDOUT/i.test(
      [error.providerCode, error.message, error.cause instanceof Error && error.cause.name].join(
        " ",
      ),
    );
  if (!timeout && status !== 429 && !(status !== undefined && status >= 500 && status < 600))
    return undefined;
  return error.retryAfterMs ?? 1000 * 2 ** attempt;
}
