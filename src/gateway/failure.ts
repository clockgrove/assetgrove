/**
 * What an adapter copies from a failed provider call into its error: the request ID, message,
 * HTTP status and the provider's error code, never a response body, headers or the request. A
 * quota refusal at the provider (a gateway 402, an OpenAI `insufficient_quota` 429) is a spend
 * refusal, `cap_refused`, not a provider error.
 */
import { BudgetExceededError } from "../budget.ts";
import { ProviderError, retryAfterMs } from "../errors.ts";
import { redact } from "../redact.ts";

/** The provider refused the call because its key's money ran out. Exit 3 `cap_refused`. */
export class ProviderQuotaError extends BudgetExceededError {
  readonly code = "cap_refused";
  readonly status: number | undefined;
  readonly providerCode: string | undefined;
  readonly requestId: string | undefined;
  constructor(message: string, status?: number, providerCode?: string, requestId?: string) {
    super(0, 0, 0, "the call");
    this.name = "ProviderQuotaError";
    this.message = redact(message);
    this.status = status;
    this.providerCode = providerCode;
    this.requestId = requestId;
  }
}

/** The status, provider code and message a provider error carries, read structurally. */
export interface FailureFacts {
  message: string;
  status?: number;
  code?: string;
  retryAfterMs?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Fetch wraps transport failures in TypeError, and an SDK can wrap that error again.
// Keep only the classification. Causes can contain private request details.
const timeoutCodes = new Set([
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "ETIMEDOUT",
]);

export function isTransportTimeout(error: unknown): boolean {
  const seen = new Set<unknown>();
  while (isRecord(error) && !seen.has(error)) {
    seen.add(error);
    const code = error["code"];
    if (error["name"] === "TimeoutError" || (typeof code === "string" && timeoutCodes.has(code)))
      return true;
    error = error["cause"];
  }
  return false;
}

/** The facts of a thrown SDK error: message, status (`statusCode`/`status`) and provider code. */
export function failureFacts(error: unknown): FailureFacts {
  // The AI SDK's RetryError wraps the last attempt's error, which holds the status and code.
  const last = isRecord(error) ? error["lastError"] : undefined;
  if (last !== undefined && last !== null) return failureFacts(last);
  if (!isRecord(error) && !(error instanceof Error)) return { message: String(error) };
  const e = error as unknown as Record<string, unknown>;
  const status = [e["statusCode"], e["status"]].find(
    (s): s is number => typeof s === "number" && Number.isInteger(s),
  );
  const data = isRecord(e["data"]) ? e["data"] : undefined;
  const inner = data && isRecord(data["error"]) ? data["error"] : undefined;
  const code = [
    isTransportTimeout(error) ? "timeout" : undefined,
    e["type"],
    inner?.["code"],
    inner?.["type"],
    e["code"],
  ].find((c): c is string => typeof c === "string" && c !== "" && !c.startsWith("ERR_"));
  let message = error instanceof Error ? error.message : String(e["message"] ?? "request failed");
  // A message that repeats the raw response body would carry whatever the body holds.
  const body = e["responseBody"];
  if (typeof body === "string" && body.trim() !== "" && message.includes(body.trim()))
    message = "request failed";
  // Gateway wraps the SDK's HTTP error, which holds the response headers.
  const cause = isRecord(e["cause"]) ? e["cause"] : undefined;
  const headers = e["responseHeaders"] ?? e["headers"] ?? cause?.["responseHeaders"];
  const header =
    headers instanceof Headers
      ? headers.get("retry-after")
      : isRecord(headers)
        ? Object.entries(headers).find(([key]) => key.toLowerCase() === "retry-after")?.[1]
        : undefined;
  const delay = typeof header === "string" ? retryAfterMs(header) : undefined;
  return {
    message,
    ...(delay !== undefined && { retryAfterMs: delay }),
    ...(status !== undefined && { status }),
    ...(code !== undefined && { code }),
  };
}

/**
 * True for a quota refusal: HTTP 402 from the gateway, or HTTP 429 with the provider code
 * `insufficient_quota` (OpenAI's code for a key out of credit or over its project budget).
 */
export function isQuotaRefusal(facts: FailureFacts): boolean {
  return facts.status === 402 || (facts.status === 429 && facts.code === "insufficient_quota");
}

/** The error an adapter throws for a failed call: a quota refusal, or a provider error. */
export function providerFailure(
  provider: string,
  label: string,
  error: unknown,
  requestId?: string,
): Error {
  if (error instanceof ProviderError || error instanceof BudgetExceededError) return error;
  const facts = failureFacts(error);
  const detail = [
    facts.status !== undefined ? `HTTP ${facts.status}` : undefined,
    facts.code !== undefined ? `code ${facts.code}` : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(", ");
  const message = `${provider} ${label}: ${facts.message}${detail ? ` (${detail})` : ""}`;
  if (isQuotaRefusal(facts)) {
    return new ProviderQuotaError(
      `refused: ${message}; the provider's own limit for this key is reached`,
      facts.status,
      facts.code,
      requestId,
    );
  }
  return new ProviderError(message, {
    ...(facts.retryAfterMs !== undefined && { retryAfterMs: facts.retryAfterMs }),
    ...(requestId !== undefined && { requestId }),
    ...(facts.status !== undefined && { status: facts.status }),
    ...(facts.code !== undefined && { providerCode: facts.code }),
  });
}
