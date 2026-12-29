import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";
import { parse as parseToml, patch as patchToml } from "@decimalturn/toml-patch";
import { isDeepStrictEqual } from "node:util";
import { InputError } from "./errors.ts";
import type { Harness } from "./keys.ts";

export const SERVER_NAME = "assetgrove";

/** The harnesses whose user-scope config file this module reads and writes. */
export type FileHarness = "claude-code" | "copilot-cli" | "codex";

export interface ServerRegistration {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export function isFileHarness(harness: Harness): harness is FileHarness {
  return harness === "claude-code" || harness === "copilot-cli" || harness === "codex";
}

/** The two variables `harnessConfigEnv` gives: where a harness keeps its user configuration. */
export type HarnessConfigEnv = Record<string, string | undefined>;

/** The user-scope config file of a harness: `override` when given, else the harness's own. */
export function harnessConfigPath(
  harness: FileHarness,
  env: HarnessConfigEnv,
  override?: string,
): string {
  if (override !== undefined) return resolve(override);
  if (harness === "claude-code") return join(env["CLAUDE_CONFIG_DIR"] || homedir(), ".claude.json");
  if (harness === "copilot-cli") return join(homedir(), ".copilot", "mcp-config.json");
  return join(env["CODEX_HOME"] || join(homedir(), ".codex"), "config.toml");
}

function readText(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

function parseJson(path: string, text: string): Record<string, unknown> {
  const errors: ParseError[] = [];
  const value = parse(text, errors, { allowTrailingComma: true });
  if (errors.length > 0 || value === null || typeof value !== "object" || Array.isArray(value))
    throw new InputError(`${path} is not a JSON object; fix it and run keys again`);
  return value as Record<string, unknown>;
}

function parseTomlFile(path: string, text: string): Record<string, unknown> {
  try {
    return parseToml(text);
  } catch {
    throw new InputError(`${path} is not valid TOML; fix it and run keys again`);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

function entryIn(
  root: Record<string, unknown>,
  harness: FileHarness,
): Record<string, unknown> | undefined {
  const servers = root[harness === "codex" ? "mcp_servers" : "mcpServers"];
  const entry = isRecord(servers) ? servers[SERVER_NAME] : undefined;
  return isRecord(entry) ? entry : undefined;
}

function envOf(entry: Record<string, unknown> | undefined): Record<string, string> | undefined {
  if (entry === undefined) return undefined;
  const env = isRecord(entry["env"]) ? entry["env"] : {};
  return Object.fromEntries(
    Object.entries(env).filter((e): e is [string, string] => typeof e[1] === "string"),
  );
}

function parsed(harness: FileHarness, path: string, text: string): Record<string, unknown> {
  if (text.trim() === "") return {};
  return harness === "codex" ? parseTomlFile(path, text) : parseJson(path, text);
}

/** The server's existing registration, as the file holds it; undefined when there is none. */
export interface Registered {
  /** The whole entry, to check at write time that nothing in it changed meanwhile. */
  entry: Record<string, unknown>;
  /** Its env's string values. */
  env: Record<string, string>;
}

/** The server's existing registration in the harness's file; undefined when there is none. */
export function readRegistration(harness: FileHarness, path: string): Registered | undefined {
  const entry = entryIn(parsed(harness, path, readText(path) ?? ""), harness);
  return entry === undefined ? undefined : { entry, env: envOf(entry)! };
}

/**
 * An HTTP or SSE server's settings, which a stdio entry must not carry: Codex refuses `url` and
 * `oauth_resource` beside `command` ("url is not supported for stdio"), and the JSON harnesses'
 * `url` and `headers` belong to their remote transports.
 */
const REMOTE_FIELDS = [
  "url",
  "headers",
  "headersHelper",
  "oauth",
  "oauth_resource",
  "http_headers",
  "env_http_headers",
  "bearer_token_env_var",
];

/**
 * The entry written: the existing one's other settings (a Copilot `tools` list, Codex's `enabled`,
 * a timeout) kept as they are, with this server's transport, command, args and env; a remote
 * transport's settings are dropped, as the entry becomes a local (stdio) one.
 */
function entryOf(
  harness: FileHarness,
  existing: Record<string, unknown> | undefined,
  server: ServerRegistration,
): Record<string, unknown> {
  const { command, args, env } = server;
  const kept = Object.fromEntries(
    Object.entries(existing ?? {}).filter(([key]) => !REMOTE_FIELDS.includes(key)),
  );
  if (harness === "codex") return { ...kept, command, args, env };
  if (harness === "claude-code") return { ...kept, type: "stdio", command, args, env };
  return { tools: ["*"], ...kept, type: "local", command, args, env };
}

/** The parsed file without this server's entry, to check that nothing else changed. */
function withoutEntry(harness: FileHarness, root: Record<string, unknown>): unknown {
  const key = harness === "codex" ? "mcp_servers" : "mcpServers";
  const copy: Record<string, unknown> = { ...root };
  if (isRecord(copy[key])) {
    const servers: Record<string, unknown> = { ...copy[key] };
    delete servers[SERVER_NAME];
    // A table the entry alone made (or emptied) is no other value.
    if (Object.keys(servers).length === 0) delete copy[key];
    else copy[key] = servers;
  }
  return JSON.parse(JSON.stringify(copy));
}

/**
 * The file with this server's entry set, through toml-patch's format-preserving patch: every other
 * table, comment and layout stays as it was.
 */
function tomlText(existing: string, before: Record<string, unknown>, entry: unknown): string {
  const servers = isRecord(before["mcp_servers"]) ? before["mcp_servers"] : {};
  const updated = { ...before, mcp_servers: { ...servers, [SERVER_NAME]: entry } };
  const eol = existing.includes("\r\n") ? "\r\n" : "\n";
  const next = patchToml(existing, updated);
  return next.endsWith(eol) ? next : `${next}${eol}`;
}

function jsonText(existing: string, entry: unknown): string {
  const text = existing.trim() === "" ? "{}" : existing;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const edits = modify(text, ["mcpServers", SERVER_NAME], entry, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol },
  });
  const next = applyEdits(text, edits);
  return next.endsWith(eol) ? next : `${next}${eol}`;
}

/**
 * Writes the server's registration into the harness's file, keeping the rest of the file and the
 * entry's other settings. `expected` is the registration the caller read before asking (undefined:
 * none); when the file now holds another entry (its command, args, env or any other setting), it
 * changed meanwhile and nothing is written.
 * The new text is checked to hold every other value of the file unchanged and exactly this entry,
 * and is written owner-only (0600), as it holds keys.
 */
export function writeRegistration(
  harness: FileHarness,
  path: string,
  server: ServerRegistration,
  expected?: Registered,
): void {
  const existing = readText(path) ?? "";
  const before = parsed(harness, path, existing);
  const current = entryIn(before, harness);
  const plain = (v: unknown) => JSON.parse(JSON.stringify(v ?? null)) as unknown;
  if (!isDeepStrictEqual(plain(current), plain(expected?.entry)))
    throw new InputError(
      `${path}'s ${SERVER_NAME} registration changed while keys was asking; nothing was written, run keys again`,
    );
  const entry = entryOf(harness, current, server);
  const text = harness === "codex" ? tomlText(existing, before, entry) : jsonText(existing, entry);
  let after: Record<string, unknown>;
  try {
    after = parsed(harness, path, text);
  } catch {
    after = {};
  }
  if (
    !isDeepStrictEqual(plain(entryIn(after, harness)), plain(entry)) ||
    !isDeepStrictEqual(withoutEntry(harness, after), withoutEntry(harness, before))
  )
    throw new InputError(
      `${path} defines ${SERVER_NAME} in a form keys cannot replace without changing the rest of the file; nothing was written, edit it by hand`,
    );
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `.${randomBytes(6).toString("hex")}.tmp`);
  writeFileSync(temp, text, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
}
