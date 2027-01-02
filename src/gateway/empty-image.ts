import type { CallRecord } from "../types.ts";
import { ProviderError } from "../errors.ts";
import type { ProviderResult } from "./provider.ts";

/** A completed picture request. Never infer this from a transport error or model prose. */
export class EmptyImageError extends ProviderError {
  readonly retryable: boolean;
  /** Safe to journal for optional calls. Never persist raw provider text. */
  readonly failure: EmptyImageFailure;

  constructor(source: string, receipt: Partial<ProviderResult>, reason?: unknown, refused = false) {
    // Only expose finish codes, never arbitrary text returned instead of the picture.
    const code = typeof reason === "string" && /^[\w-]{1,64}$/u.test(reason) ? reason : undefined;
    const retryable =
      !refused &&
      (reason == null ||
        reason === "" ||
        /^(length|max[_-]?tokens|stop|other|unknown|end_turn|image_other|no_image)$/i.test(
          code ?? "",
        ));
    const detail = code ? ` (finish reason ${code})` : "";
    super(`${source} returned no image${detail}${refused ? " (refused)" : ""}`, {
      costUsd: receipt.costUsd,
      requestId: receipt.requestIdSource === "local" ? undefined : receipt.requestId,
    });
    this.retryable = retryable;
    this.failure = { source, code, refused };
  }

  static replay(failure: EmptyImageFailure, record?: CallRecord): EmptyImageError {
    return new EmptyImageError(
      failure.source,
      {
        requestId: record?.requestId,
        requestIdSource: record?.requestIdSource,
        costUsd: record?.costUsd ?? undefined,
      },
      failure.code,
      failure.refused,
    );
  }
}

export interface EmptyImageFailure {
  source: string;
  code?: string;
  refused: boolean;
}

/** A refusal can accompany a generic finish code. Ignore the text of the refusal. */
export function pictureRefused(reply: Record<string, unknown>): boolean {
  return Boolean(
    reply["refusal"] ||
      reply["blocked"] ||
      reply["error"] ||
      reply["blockReason"] ||
      reply["block_reason"] ||
      reply["content_filter"] ||
      [reply["finish_reason"], reply["finishReason"], reply["native_finish_reason"]].some(
        (reason) => typeof reason === "string" && policyFinish(reason),
      ),
  );
}

export function policyFinish(reason: string): boolean {
  return /safety|filter|block|policy|recitation|prohibited|refus|moderation|copyright|restricted/i.test(
    reason,
  );
}
