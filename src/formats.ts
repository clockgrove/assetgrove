/**
 * Format lines for shared files and settings: `format: "assetgrove-<kind>/<n>"`. `readFormat`
 * refuses a missing, newer, older or unknown format.
 */
import { InputError } from "./errors.ts";

/** Every kind that carries a format line, with the version this build reads and writes. */
export const FORMAT_VERSIONS = {
  "target-profile": 2,
  "style-bible": 1,
  "style-preset": 1,
  recipe: 1,
  "style-recipe": 1,
  settings: 2,
  blocklist: 1,
  delivery: 1,
} as const satisfies Record<string, number>;

export type FormatKind = keyof typeof FORMAT_VERSIONS;

/** Why a format line was refused. */
export type FormatReason = "missing" | "too_new" | "too_old" | "unknown";

/** A refused format line; the CLI exits 2 with code `format_unsupported`. */
export class FormatError extends InputError {
  readonly code = "format_unsupported";
  readonly reason: FormatReason;
  readonly source: string;

  constructor(reason: FormatReason, source: string, message: string) {
    super(message);
    this.name = "FormatError";
    this.reason = reason;
    this.source = source;
  }
}

/** The format line a current file of `kind` carries. */
export function formatLine(kind: FormatKind): string {
  return `assetgrove-${kind}/${FORMAT_VERSIONS[kind]}`;
}

export interface FormatResult {
  /** The value, whose `format` is the current version. */
  value: Record<string, unknown>;
  version: number;
}

/**
 * Checks `value.format` against `kind` and returns the value at the current version. `source`
 * names the file in messages. `current` overrides the version this build reads (tests only).
 */
export function readFormat(
  kind: string,
  value: unknown,
  source: string,
  current: number | undefined = (FORMAT_VERSIONS as Record<string, number>)[kind],
): FormatResult {
  if (current === undefined) {
    throw new FormatError("unknown", source, `${source}: unknown format kind "${kind}".`);
  }
  const expected = `assetgrove-${kind}/${current}`;
  const record =
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const format = record?.["format"];
  if (record === undefined || format === undefined) {
    throw new FormatError(
      "missing",
      source,
      `${source} has no format line; add "format": "${expected}".`,
    );
  }
  const match = typeof format === "string" ? /^assetgrove-(.+)\/(\d+)$/.exec(format) : null;
  if (!match || match[1] !== kind) {
    throw new FormatError(
      "unknown",
      source,
      `${source}: unknown format ${JSON.stringify(format)}; expected "${expected}".`,
    );
  }
  const version = Number(match[2]);
  if (version > current) {
    throw new FormatError(
      "too_new",
      source,
      `${source} has format "${format}", newer than this Assetgrove reads ("${expected}"); upgrade Assetgrove.`,
    );
  }
  if (version < current) {
    throw new FormatError(
      "too_old",
      source,
      `${source} has format "${format}", an earlier format this Assetgrove no longer reads; change its format line to "${expected}".`,
    );
  }
  return { value: record, version };
}
