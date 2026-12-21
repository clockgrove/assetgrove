import { GroveIndexError, type GroveIndexErrorCode, MODEL_MANIFEST } from "@clockgrove/groveindex";

/** A structured failure of the search package. `code` is stable; `hint` names the fix. */
export type SearchErrorCode =
  | "model_missing"
  | "model_unpinned"
  | "setup_failed"
  | "hash_mismatch"
  | "invalid_input"
  | "settings_invalid"
  | "extension_unavailable"
  | "store_locked"
  | "embedder_changed"
  | GroveIndexErrorCode;

export class SearchError extends Error {
  readonly code: SearchErrorCode;
  readonly hint: string | undefined;
  readonly details: Record<string, unknown>;
  constructor(
    code: SearchErrorCode,
    message: string,
    options: { hint?: string; details?: Record<string, unknown>; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "SearchError";
    this.code = code;
    this.hint = options.hint;
    this.details = options.details ?? {};
  }
}

const REBUILD_HINT =
  "Run `assetgrove search index --rebuild` to rebuild it under the new embedder.";
const UNCLEAN_HINT = "Commit or stash the changes, then run `assetgrove search index` again.";
const SETUP_HINT = "Run `assetgrove extensions setup search` to download the model.";
const CREDENTIALS_HINT =
  "Set the variables search.store.credentialsEnv names in the developer settings.";

export function assertSupportedPlatform(
  p: { platform: string; arch: string } = { platform: process.platform, arch: process.arch },
): void {
  if (p.platform === "darwin" && p.arch === "x64") {
    throw new SearchError(
      "extension_unavailable",
      "Search is unavailable on Intel Macs: neither LanceDB (since 0.23) nor onnxruntime-node builds for darwin-x64.",
      { details: { reason: "platform", platform: p.platform, arch: p.arch } },
    );
  }
}

/** What GroveIndex refused, as the code, hint and details core reads off a slot error. */
export function searchError(error: GroveIndexError): SearchError {
  const { message, details, hint } = error;
  const options = (h: string | undefined = hint) => ({
    ...(h !== undefined && { hint: h }),
    details,
    cause: error,
  });
  switch (error.code) {
    case "platform_unsupported":
      return new SearchError("extension_unavailable", message, {
        details: { reason: "platform", ...details },
        cause: error,
      });
    case "embedder_changed":
      return new SearchError(
        "embedder_changed",
        `${message} ${REBUILD_HINT}`,
        options(REBUILD_HINT),
      );
    case "source_unclean":
      return new SearchError("invalid_input", message, options(UNCLEAN_HINT));
    case "store_settings_invalid":
      return new SearchError("settings_invalid", message, options(CREDENTIALS_HINT));
    case "unauthorized":
      return new SearchError("settings_invalid", message, {
        hint: "Check the key the variable search.store.credentialsEnv.serverKey names.",
        details,
        cause: error,
      });
    case "model_missing": {
      // GroveIndex's message names its own setup command; the one that installs the model here is Assetgrove's.
      const missing = Array.isArray(details?.missing)
        ? ` (missing ${details.missing.join(", ")})`
        : "";
      return new SearchError(
        "model_missing",
        `The ${MODEL_MANIFEST.id} model is not installed${missing}. ${SETUP_HINT}`,
        { hint: SETUP_HINT, details, cause: error },
      );
    }
    case "download_failed":
      return new SearchError("setup_failed", message, options());
    default:
      return new SearchError(error.code, message, options());
  }
}

/** Runs `f` so a caller only ever sees a SearchError. */
export async function mapped<R>(f: () => Promise<R>): Promise<R> {
  try {
    return await f();
  } catch (error) {
    throw error instanceof GroveIndexError ? searchError(error) : error;
  }
}

/** What a read that would embed refuses without core's paid-run port. */
export const paidRunRequired = (): SearchError =>
  new SearchError(
    "invalid_input",
    "This needs the hosted embedder, which embeds only in a paid request that was confirmed first.",
    {
      hint: "Use the find tool (assetgrove find) with words, or search index; both ask before they spend.",
    },
  );
