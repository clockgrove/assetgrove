/**
 * Canonical JSON and hashing for library records: object keys sorted recursively, no whitespace,
 * so the same content always yields the same bytes and the same id.
 */
import { createHash } from "node:crypto";
import type { Provenance } from "../types.ts";

/** JSON with object keys in code-unit order, arrays in order and `undefined` members dropped. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const object = value as Record<string, unknown>;
    const members = Object.keys(object)
      .filter((key) => object[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`);
    return `{${members.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Lower-case hex SHA-256 of text (UTF-8) or bytes. */
export function sha256Hex(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex");
}

/** The sha256 of a record's calls, which the media's mark carries (MarkOptions.callsSha256). */
export function callsSha256(record: Pick<Provenance, "calls">): string {
  const calls = Array.isArray(record.calls) ? record.calls : [];
  return sha256Hex(canonicalJson(JSON.parse(JSON.stringify(calls))));
}
