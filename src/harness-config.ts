import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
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

/** The user-scope config file of a harness: `override` when given, else the harness's own. */
export function harnessConfigPath(
  harness: FileHarness,
  env: Record<string, string | undefined>,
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

/** The env of the server's existing registration; undefined when there is none. */
export function readRegistration(
  harness: FileHarness,
  path: string,
): Record<string, string> | undefined {
  const text = readText(path);
  if (text === undefined || text.trim() === "") return undefined;
  const root = harness === "codex" ? parseTomlFile(path, text) : parseJson(path, text);
  const servers = root[harness === "codex" ? "mcp_servers" : "mcpServers"];
  const entry = isRecord(servers) ? servers[SERVER_NAME] : undefined;
  if (!isRecord(entry)) return undefined;
  const env = isRecord(entry["env"]) ? entry["env"] : {};
  return Object.fromEntries(
    Object.entries(env).filter((e): e is [string, string] => typeof e[1] === "string"),
  );
}

function entryOf(harness: Exclude<FileHarness, "codex">, server: ServerRegistration) {
  const { command, args, env } = server;
  return harness === "claude-code"
    ? { type: "stdio", command, args, env }
    : { type: "local", command, args, tools: ["*"], env };
}

const HEADER = /^\s*\[\[?\s*mcp_servers\s*\.\s*["']?assetgrove["']?\s*(\.[^\]]*)?\]\]?/;

function withoutServerTables(text: string): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const kept: string[] = [];
  let skipping = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) skipping = HEADER.test(line);
    if (!skipping) kept.push(line);
  }
  return kept.join(eol).replace(/(\r?\n)+$/, "");
}

function tomlText(path: string, existing: string, server: ServerRegistration): string {
  const table = { mcp_servers: { [SERVER_NAME]: server } };
  const eol = existing.includes("\r\n") ? "\r\n" : "\n";
  const rest = withoutServerTables(existing);
  const added = stringifyToml(table).replace(/\r?\n/g, eol);
  const text = `${rest === "" ? "" : `${rest}${eol}${eol}`}${added}${eol}`;
  const written = parseTomlFile(path, text);
  const back = (written["mcp_servers"] as Record<string, unknown> | undefined)?.[SERVER_NAME];
  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(back ?? null)), server))
    throw new InputError(
      `${path} defines mcp_servers.${SERVER_NAME} in a form keys cannot replace; remove it and run keys again`,
    );
  return text;
}

function jsonText(path: string, existing: string, entry: unknown): string {
  const text = existing.trim() === "" ? "{}" : existing;
  parseJson(path, text);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const edits = modify(text, ["mcpServers", SERVER_NAME], entry, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol },
  });
  const next = applyEdits(text, edits);
  parseJson(path, next);
  return next.endsWith(eol) ? next : `${next}${eol}`;
}

/** Writes the server's registration into the harness's file, keeping the rest of the file. */
export function writeRegistration(
  harness: FileHarness,
  path: string,
  server: ServerRegistration,
): void {
  const existing = readText(path) ?? "";
  const text =
    harness === "codex"
      ? tomlText(path, existing, server)
      : jsonText(path, existing, entryOf(harness, server));
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600;
  const temp = join(dir, `.${randomBytes(6).toString("hex")}.tmp`);
  writeFileSync(temp, text, { mode });
  renameSync(temp, path);
}
