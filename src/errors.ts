/**
 * The exit and error-code table (design section 5): every refusal names one error code, and each
 * code maps to one exit. InputError and ProviderError are the typed failures most code throws.
 */
import { redact } from "./redact.ts";

/** Each exit code with what it means. Exit 0 is success and has no error code. */
export const EXIT_MEANING = {
  0: "success",
  1: "internal error",
  2: "invalid input",
  3: "spend refused",
  4: "provider error",
  5: "QA found nothing",
  6: "written output rejected",
  7: "licence refused",
  8: "a person must confirm",
  9: "prompt refused",
} as const;

/** Every error code and its exit. */
export const EXIT = {
  internal_error: 1,
  candidate_error: 1,
  invalid_input: 2,
  not_ready: 2,
  settings_invalid: 2,
  key_tracked: 2,
  git_required: 2,
  lfs_required: 2,
  format_unsupported: 2,
  extension_unavailable: 2,
  extension_refused: 2,
  extension_conflict: 2,
  route_unavailable: 2,
  plan_changed: 2,
  run_in_progress: 2,
  command_refused: 2,
  asset_id_reserved: 2,
  asset_conflict: 2,
  version_exists: 2,
  version_changed: 2,
  card_field_owned: 2,
  provenance_mismatch: 2,
  restricted_media_public: 2,
  storage_level_looser: 2,
  storage_unset: 2,
  storage_failed: 2,
  storage_pinned: 2,
  storage_denied: 2,
  storage_unauthenticated: 2,
  storage_expired: 2,
  storage_path_unsafe: 2,
  github_approval_refused: 2,
  cap_refused: 3,
  provider_limit_undeclared: 3,
  provider_limit_mismatch: 3,
  spend_hold: 3,
  provider_error: 4,
  install_failed: 4,
  qa_found_nothing: 5,
  validator_rejected: 6,
  handoff_check_failed: 6,
  library_check_failed: 6,
  storage_checksum: 6,
  storage_missing: 6,
  license_refused: 7,
  confirmation_required: 8,
  confirmation_declined: 8,
  github_approval_pending: 8,
  prompt_refused: 9,
} as const satisfies Record<string, Exclude<keyof typeof EXIT_MEANING, 0>>;

export type ErrorCode = keyof typeof EXIT;

/** The caller's input is unusable: a bad spec, file, option or state. Nothing was spent. */
export class InputError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "InputError";
  }
}

/** What a model or a pack returned cannot be used, and the message says why. It is not a crash. */
export class CandidateOutputError extends Error {}

export interface MissingInput {
  field: string;
  fix: string;
  optional?: true;
}

export class MissingInputsError extends InputError {
  readonly missingInputs: MissingInput[];
  constructor(missingInputs: MissingInput[]) {
    super(
      missingInputs
        .map(({ field, fix, optional }) => `${field}${optional ? " (optional)" : ""}: ${fix}`)
        .join("\n"),
    );
    this.missingInputs = missingInputs;
  }
}

/** A plan, saved or confirmed, that no longer matches what its inputs and the settings resolve to: exit 2 `plan_changed`. */
export class PlanChangedError extends InputError {
  readonly code = "plan_changed";
  constructor(message: string) {
    super(message);
    this.name = "PlanChangedError";
  }
}

/** A refusal of settings or the environment they allow, with the code `settings_invalid`. */
export class SettingsError extends InputError {
  readonly code = "settings_invalid";

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SettingsError";
  }
}

/**
 * A refused environment variable is set (`settings_invalid`); `fix` is the one step that allows it:
 * the tool, its arguments and the command line.
 */
export class EnvironmentRefusedError extends SettingsError {
  readonly fix: { tool: string; arguments: Record<string, unknown>; command: string };

  constructor(message: string, fix: EnvironmentRefusedError["fix"]) {
    super(message);
    this.name = "EnvironmentRefusedError";
    this.fix = fix;
  }
}

/** A prerequisite is missing, with the code `not_ready`; `fix` is how to provide it. */
export class NotReadyError extends InputError {
  readonly code = "not_ready";
  readonly fix: string;

  constructor(message: string, fix: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "NotReadyError";
    this.fix = fix;
  }
}

/**
 * A model provider call failed or returned nothing usable. Its message is redacted. When the
 * provider answered, `status` is its HTTP status and `providerCode` its error code, so callers
 * decide on those rather than on the message.
 */
export class ProviderError extends Error {
  readonly status: number | undefined;
  readonly providerCode: string | undefined;
  /** How long the provider asked to wait before trying again (its `Retry-After`), in ms. */
  readonly retryAfterMs: number | undefined;
  /**
   * What the provider reports the failed call cost, in USD, when it reports one (a request
   * OpenRouter answered with no audio): a call that settles at reported cost settles at it, not at
   * its reservation.
   */
  readonly costUsd: number | undefined;
  /**
   * The provider's own ID for the failed request, when it gave one (an OpenRouter generation ID):
   * the ledger settles under it, so reconcile can look the call's cost up.
   */
  readonly requestId: string | undefined;
  constructor(
    message: string,
    options?: ErrorOptions & {
      status?: number;
      providerCode?: string;
      retryAfterMs?: number;
      costUsd?: number;
      requestId?: string;
    },
  ) {
    super(redact(message), options);
    this.name = "ProviderError";
    this.status = options?.status;
    this.providerCode = options?.providerCode;
    this.retryAfterMs = options?.retryAfterMs;
    this.costUsd = options?.costUsd;
    this.requestId = options?.requestId;
  }
}

/** A completed image request with no image in the reply. */
export class MissingImageError extends ProviderError {}

/** The adapter rejected the input locally before submitting a billable job. */
export class LocalJobRefusal extends ProviderError {}

/** A `Retry-After` header in ms (delay seconds or an HTTP date); undefined when absent or unreadable. */
export function retryAfterMs(header: string | null, now = Date.now()): number | undefined {
  if (header === null || header.trim() === "") return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds * 1000 : undefined;
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/**
 * A queued job's call stopped with the job journaled and its reservation open (design section 9):
 * the deadline, an `unknown` status, a submit that may have reached the provider, or a person must
 * look. Exit 4 `provider_error`. It is not a `ProviderError`, so a loop that goes on past one failed
 * candidate stops on it rather than pay for new work while the journaled job waits to be collected.
 */
export class JobStoppedError extends Error {
  readonly code = "provider_error";
  constructor(message: string, options?: ErrorOptions) {
    super(redact(message), options);
    this.name = "JobStoppedError";
  }
}

/**
 * A call refused because another task of the `runConcurrently` it runs in has failed. Its
 * `cause` is that first error, which the helper itself throws. It is not a `ProviderError`, so a
 * site that tolerates its own call's provider failure (an unscored candidate) does not take the
 * refusal for one and carry on. Exit 4 `provider_error` should it ever reach the command.
 */
export class ConcurrentStopError extends Error {
  readonly code = "provider_error";
  constructor(cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    super(redact(`stopped: another concurrent task failed: ${message}`), { cause });
    this.name = "ConcurrentStopError";
  }
}
