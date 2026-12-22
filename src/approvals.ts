/**
 * Commands a developer writes (design section 8): the profile's validator, the profile style's
 * material compression and preview commands, and the CLI's --provider-script module. Each runs only
 * with an approval tied to its exact `commandHash`: listed in `settings.commands.approved`, or a
 * record at `<configDir>/approvals/<hex>.json`, or, for one run, the developer settings' `delegation`
 * with the `command` scope (method `delegated`). Otherwise a person is asked (kind `command`) and the
 * accept is recorded; with no channel the command exits 8 `confirmation_required` carrying it, and
 * `assetgrove confirm <hex>` approves it. Commands never run through a shell; on Windows a `.cmd`
 * or `.bat` shim is refused (exit 2 `command_refused`).
 */
import { terminalCommand } from "./confirm/command.ts";
import { isGitMarker } from "./git-marker.ts";
import { createHash, randomBytes } from "node:crypto";
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { searchPath, windowsSearchPath, type Env } from "./env.ts";
import { savePending } from "./confirm/pending.ts";
import type { ConfirmPort, ConfirmRequest } from "./confirm/prompt.ts";
import type { RequestConfirmation } from "./confirm/index.ts";
import { delegatedFields, delegationFor } from "./confirm/delegation.ts";
import { confirmOnGithub } from "./confirm/github.ts";
import type { GithubWait } from "./confirm/github.ts";
import type { GithubApprovalFields } from "./types.ts";
import { loadSettings } from "./settings.ts";
import type { Settings } from "./settings.ts";

/** The gated kinds. There is no `material-encode` operation. */
export const COMMAND_KINDS = [
  "validator",
  "material-compression",
  "material-preview",
  "provider-script",
  "tool",
] as const;
export type CommandKind = (typeof COMMAND_KINDS)[number];

/** What a command's hash covers, and the hash. */
export interface CommandIdentity {
  kind: CommandKind;
  /** For kind `tool`, the pack's tool id (`<name>:<id>`), inside the hash; absent otherwise. */
  tool?: string;
  /** The argv template, before placeholders are filled. */
  argv: string[];
  /** Relative to the Git top level with `/` (`.` for the top level), or absolute outside one. */
  cwd: string;
  /** The sha256 of each argv element that is a regular file under cwd, by its `/` path from cwd. */
  files: Record<string, string>;
  /** sha256 hex of the canonical `{kind, argv, cwd, files}`. */
  hash: string;
  /**
   * The project the command runs in, outside the hash: the real path of cwd's Git top level, or of
   * cwd outside one. An approval record holds only for the projects it lists.
   */
  root: string;
}

/** How a command came to be approved. */
export type ApprovalMethod =
  "settings" | "tty" | "terminal" | "elicitation" | "delegated" | "github";

/** A command step as provenance records it. */
export interface CommandStep {
  kind: CommandKind;
  /** For kind `tool`, the pack's tool id. */
  tool?: string;
  hash: string;
  method: ApprovalMethod;
  /** For method `delegated`: the command run, who delegated it, the scope and the client. */
  argv?: string[];
  delegatedBy?: string;
  scope?: "command";
  client?: string;
  selfReported?: true;
  /** For method `github`: the approver, their comment's URL and when they made it. */
  github?: GithubApprovalFields;
}

/**
 * What deciding an approval reads: the settings, a channel to ask a person when there is one, and
 * the client's name a delegated step names.
 */
export interface ApprovalGate {
  settings: Pick<
    Settings,
    | "configDir"
    | "stateDir"
    | "mode"
    | "commands"
    | "contentCredentials"
    | "audio"
    | "delegation"
    | "githubApproval"
    | "storage"
  >;
  prompt?: ConfirmPort;
  client?: string;
}

/** An approval record as written to `<configDir>/approvals/<hex>.json`. */
export interface ApprovalRecord {
  kind: CommandKind;
  tool?: string;
  hash: string;
  argv: string[];
  cwd: string;
  files: Record<string, string>;
  /** The projects (`CommandIdentity.root`) a person approved the command in. */
  roots: string[];
  method: "tty" | "terminal" | "elicitation" | "github";
  at: string;
  /** For method `github`: the approver, their comment's URL and when they made it. */
  github?: GithubApprovalFields;
}

/** The `error.confirmation` of a gated command no one approved. */
export interface CommandConfirmation {
  kind: "command";
  id: string;
  summary: string;
  confirmCommand: string;
  command: CommandIdentity;
}

/** The `error.confirmation` of a settings change no one confirmed (src/settings-write.ts). */
export interface SettingsConfirmation {
  kind: "settings";
  id: string;
  summary: string;
  confirmCommand: string;
  /** The field paths the one confirmation writes, each with its own `confirmedBy` entry. */
  fields: string[];
  /** The lines the person will read, by field path: each cap and each provider's limit in words. */
  request: Record<string, unknown>;
  /** The change the id hashes, as values: `caps`, `limits` (in order of provider id) and the rest. */
  change: object;
}

/**
 * What exit 8 asks a person to confirm: a command, or a spend, pick, write or settings request;
 * with `github` when it waits for, or was declined by, a person on GitHub (src/confirm/github.ts).
 */
export type Confirmation = (CommandConfirmation | RequestConfirmation | SettingsConfirmation) & {
  github?: GithubWait;
};

/** The exit-8 codes: no one confirmed, a person declined, or it waits for a GitHub approval. */
export type ConfirmationCode =
  "confirmation_required" | "confirmation_declined" | "github_approval_pending";

/**
 * Exit 8: a person must confirm (`confirmation_required` or `_declined`). A paid call outside any
 * run has no request to name, so its confirmation is absent.
 */
export class ConfirmationError extends Error {
  readonly code: ConfirmationCode;
  readonly confirmation: Confirmation | undefined;
  constructor(code: ConfirmationCode, message: string, confirmation?: Confirmation) {
    super(message);
    this.name = "ConfirmationError";
    this.code = code;
    this.confirmation = confirmation;
  }
}

/** Exit 2 `command_refused`: a command Assetgrove will not start. */
export class CommandRefusedError extends Error {
  readonly code = "command_refused";
  constructor(message: string) {
    super(message);
    this.name = "CommandRefusedError";
  }
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** The real path, or its nearest existing ancestor's real path joined with the rest. */
function real(path: string): string {
  if (existsSync(path)) return realpathSync.native(path);
  const parent = dirname(path);
  return parent === path ? path : join(real(parent), basename(path));
}

/** The nearest directory at or above `dir` holding a `.git` entry (a directory or a file). */
export function gitTopLevel(dir: string): string | undefined {
  for (let at = real(resolve(dir)); ; at = dirname(at)) {
    if (isGitMarker(join(at, ".git"))) return at;
    if (dirname(at) === at) return undefined;
  }
}

const toPosix = (path: string) => path.split(sep).join("/");

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return isFile(path);
  } catch {
    return false;
  }
}

/**
 * The canonical JSON of an identity: fixed key order, files sorted by path. A `tool` identity adds
 * its tool id, so every other kind's hash is what it always was.
 */
function canonical(identity: Omit<CommandIdentity, "hash" | "root">): string {
  const files = Object.fromEntries(
    Object.entries(identity.files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  const { kind, argv, cwd } = identity;
  return JSON.stringify(
    kind === "tool" ? { kind, tool: identity.tool, argv, cwd, files } : { kind, argv, cwd, files },
  );
}

/** The identity of `{kind, tool?, argv, cwd, files}` in the project `root`, its hash computed. */
export function identityOf(
  identity: Omit<CommandIdentity, "hash" | "root">,
  root: string,
): CommandIdentity {
  return { ...identity, hash: sha256Hex(canonical(identity)), root };
}

/**
 * The identity a stored `{kind, argv, cwd, files, root}` describes, when it is well formed and
 * `{kind, argv, cwd, files}` hashes to `hash`; otherwise undefined. `assetgrove confirm` approves only a pending request whose shown
 * command is the one its id names.
 */
export function verifiedIdentity(details: unknown, hash: string): CommandIdentity | undefined {
  if (typeof details !== "object" || details === null) return undefined;
  const d = details as Record<string, unknown>;
  const kind = d.kind;
  if (typeof kind !== "string" || !(COMMAND_KINDS as readonly string[]).includes(kind)) {
    return undefined;
  }
  if (!Array.isArray(d.argv) || !d.argv.every((a) => typeof a === "string")) return undefined;
  if (typeof d.cwd !== "string") return undefined;
  if (typeof d.files !== "object" || d.files === null || Array.isArray(d.files)) return undefined;
  const files = d.files as Record<string, unknown>;
  if (!Object.values(files).every((v) => typeof v === "string")) return undefined;
  if (typeof d.root !== "string" || d.root === "") return undefined;
  if (kind === "tool" && typeof d.tool !== "string") return undefined;
  const identity = {
    kind: kind as CommandKind,
    ...(kind === "tool" && { tool: d.tool as string }),
    argv: [...(d.argv as string[])],
    cwd: d.cwd,
    files: { ...(files as Record<string, string>) },
  };
  return sha256Hex(canonical(identity)) === hash ? { ...identity, hash, root: d.root } : undefined;
}

/** The project of a cwd: the real path of its Git top level, or of the cwd outside one. */
export function projectOf(cwd: string): string {
  const full = real(resolve(cwd));
  return gitTopLevel(full) ?? full;
}

/** The cwd as hashed: relative to its Git top level with `/`, or absolute outside a repository. */
export function hashedCwd(cwd: string): string {
  const full = real(resolve(cwd));
  const top = gitTopLevel(full);
  if (top === undefined) return toPosix(full);
  return toPosix(relative(top, full)) || ".";
}

/**
 * The identity of a command run in `cwd` from an argv template. Every argv element without a
 * placeholder that names a regular file under cwd is hashed into `files`.
 */
export function commandIdentity(kind: CommandKind, argv: string[], cwd: string): CommandIdentity {
  const full = real(resolve(cwd));
  const files: Record<string, string> = {};
  for (const arg of argv) {
    if (arg === "" || arg.includes("{{")) continue;
    // An absolute argument is compared by its real path, as the cwd is: a file inside the project
    // named through a symlink or an 8.3 short path is still hashed, so changing it asks again.
    const path = isAbsolute(arg) ? real(arg) : resolve(full, arg);
    const rel = relative(full, path);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel) || !isFile(path)) continue;
    files[toPosix(rel)] = sha256Hex(readFileSync(path));
  }
  const identity = { kind, argv: [...argv], cwd: hashedCwd(full), files };
  return { ...identity, hash: sha256Hex(canonical(identity)), root: projectOf(full) };
}

/**
 * The identity of a --provider-script module: argv is its file name, cwd its directory and files
 * its sha256, so the hash follows the module's place in its repository and its bytes.
 */
export function scriptIdentity(modulePath: string): CommandIdentity {
  const full = real(resolve(modulePath));
  if (!isFile(full)) {
    // An unreadable module still gets a stable identity; loading it then fails as invalid input.
    const identity = {
      kind: "provider-script" as const,
      argv: [basename(full)],
      cwd: hashedCwd(dirname(full)),
      files: {},
    };
    return { ...identity, hash: sha256Hex(canonical(identity)), root: projectOf(dirname(full)) };
  }
  return commandIdentity("provider-script", [basename(full)], dirname(full));
}

/** What a command is called in a message: `the validator command`, `the tool godot:engine`. */
function named(identity: Pick<CommandIdentity, "kind" | "tool">): string {
  return identity.kind === "tool" ? `the tool ${identity.tool}` : `the ${identity.kind} command`;
}

function confirmation(identity: CommandIdentity): CommandConfirmation {
  return {
    kind: "command",
    id: identity.hash,
    summary: `run ${named(identity)} ${JSON.stringify(identity.argv)} in ${identity.cwd}`,
    confirmCommand: terminalCommand(identity.hash),
    command: {
      kind: identity.kind,
      ...(identity.tool !== undefined && { tool: identity.tool }),
      hash: identity.hash,
      argv: identity.argv,
      cwd: identity.cwd,
      files: identity.files,
      root: identity.root,
    },
  };
}

/** A typed path as a person reads it: its last name. */
function pathName(path: string): string {
  return (
    path
      .split(/[\\/]+/)
      .filter(Boolean)
      .at(-1) ?? "."
  );
}

/**
 * An argument as a person reads it. Only a path its source types as one is reduced to its last
 * name: the command itself, an absolute or `./`, `../`, `~/` path, or a file the identity hashed.
 * A link reads "a link". Any other argument (`idle/walk`, `$5/month`) is shown whole, so no word
 * of it is lost. A `--flag=value` argument keeps its flag and reads its value so.
 */
function plainArg(arg: string, identity: CommandIdentity, command = false): string {
  const [, flag = "", value = arg] = /^(--?[^=/\\\s]+=)?(.*)$/s.exec(arg) ?? [];
  const spaced = /\s/.test(value);
  if (!spaced && /^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return `${flag}a link`;
  if (!/[\\/]/.test(value)) return arg;
  const typed =
    command ||
    isAbsolute(value) ||
    win32.isAbsolute(value) ||
    /^(\.{1,2}|~)[\\/]/.test(value) ||
    Object.hasOwn(identity.files, value.replaceAll("\\", "/"));
  return typed ? `${flag}${pathName(value)}` : arg;
}

/** The confirmation request of a command, as a form or a prompt shows it. */
export function commandRequest(identity: CommandIdentity): ConfirmRequest {
  return {
    kind: "command",
    id: identity.hash,
    question:
      identity.kind === "tool"
        ? `Run the tool ${identity.tool}?`
        : `Run the ${identity.kind} command ${plainArg(identity.argv[0] ?? "", identity, true)}?`,
    points: [
      `Runs: ${identity.argv.map((arg, i) => plainArg(arg, identity, i === 0)).join(" ")}`,
      `In the folder ${identity.cwd === "." ? "of the project" : pathName(identity.cwd)}`,
    ],
    summary:
      identity.kind === "tool"
        ? `Assetgrove wants to run the tool ${identity.tool} a pack declares, in scratch:`
        : `Assetgrove wants to run a ${identity.kind} command a file names:`,
    details: {
      kind: identity.kind,
      ...(identity.tool !== undefined && { tool: identity.tool }),
      argv: identity.argv,
      cwd: identity.cwd,
      files: identity.files,
      root: identity.root,
      hash: identity.hash,
    },
  };
}

/** Where a command's approval record lives. */
export function approvalPath(configDir: string, hash: string): string {
  return join(configDir, "approvals", `${hash}.json`);
}

/**
 * Writes an approval record for a command a person accepted in the project `identity.root`,
 * keeping the projects an earlier record of the same hash lists.
 */
export async function writeApproval(
  configDir: string,
  identity: CommandIdentity,
  method: ApprovalRecord["method"],
  github?: GithubApprovalFields,
): Promise<string> {
  const earlier = await readRecord(configDir, identity.hash);
  const record: ApprovalRecord = {
    kind: identity.kind,
    ...(identity.tool !== undefined && { tool: identity.tool }),
    hash: identity.hash,
    argv: identity.argv,
    cwd: identity.cwd,
    files: identity.files,
    roots: [...new Set([...(earlier?.roots ?? []), identity.root])],
    method,
    at: new Date().toISOString(),
    ...(github !== undefined && { github }),
  };
  const path = approvalPath(configDir, identity.hash);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(record, null, 2)}\n`);
  return path;
}

/** The approval record of a hash, when one exists, names that hash and lists its projects. */
async function readRecord(configDir: string, hash: string): Promise<ApprovalRecord | undefined> {
  let record: Partial<ApprovalRecord>;
  try {
    record = JSON.parse(await readFile(approvalPath(configDir, hash), "utf8")) as ApprovalRecord;
  } catch {
    return undefined;
  }
  const listed = Array.isArray(record.roots) && record.roots.every((r) => typeof r === "string");
  return record.hash === hash && listed ? (record as ApprovalRecord) : undefined;
}

/**
 * The approval record of a command, when one exists for its hash and lists its project: the same
 * command in another project is asked again.
 */
export async function readApproval(
  configDir: string,
  identity: Pick<CommandIdentity, "hash" | "root">,
): Promise<ApprovalRecord | undefined> {
  const record = await readRecord(configDir, identity.hash);
  return record?.roots.includes(identity.root) ? record : undefined;
}

/**
 * Records one delegated command approval at `<stateDir>/delegated/<time>-<hex>.json`: the step
 * (argv, `delegatedBy`, scope, client, `selfReported`), its cwd and when. Every delegated command
 * leaves this record, a provider script too, whose run keeps no command step; it approves nothing
 * later (approval files live under `<configDir>/approvals`).
 */
async function recordDelegated(stateDir: string, step: CommandStep, cwd: string): Promise<void> {
  const at = new Date().toISOString();
  const dir = join(stateDir, "delegated");
  await mkdir(dir, { recursive: true });
  const name = `${at.replace(/[:.]/g, "-")}-${step.hash}-${randomBytes(4).toString("hex")}.json`;
  await writeFile(join(dir, name), `${JSON.stringify({ ...step, cwd, at }, null, 2)}\n`);
}

/**
 * Returns how a command is approved, asking a person when no approval exists and a channel can.
 * Sources, in order: `settings.commands.approved` (in any project); attended, the record at
 * `<configDir>/approvals/<hex>.json` when it lists the command's project; the settings'
 * `delegation` with the `command` scope, for this run only (it writes no approval record, only
 * the delegated record under `<stateDir>/delegated`); under headless settings nothing else
 * counts; the prompt, whose accept writes that record.
 * Otherwise the request is saved to `<stateDir>/pending/<hex>.json`; with `githubApproval` set, an
 * approval on GitHub writes that record (method `github`, src/confirm/github.ts), else exit 8
 * carries the command.
 */
export async function requireApproval(
  identity: CommandIdentity,
  gate: ApprovalGate,
): Promise<CommandStep> {
  const { settings } = gate;
  const step = (method: ApprovalMethod): CommandStep => ({
    kind: identity.kind,
    ...(identity.tool !== undefined && { tool: identity.tool }),
    hash: identity.hash,
    method,
  });
  if (settings.commands.approved.some((entry) => entry.hash.toLowerCase() === identity.hash))
    return step("settings");
  const asked = confirmation(identity);
  const record =
    settings.mode === "headless" ? undefined : await readApproval(settings.configDir, identity);
  if (record !== undefined) return step(record.method);
  const delegation = delegationFor(settings, "command");
  if (delegation !== undefined) {
    const delegated: CommandStep = {
      ...step("delegated"),
      argv: identity.argv,
      ...delegatedFields(delegation, "command", gate.client),
      scope: "command",
    };
    await recordDelegated(settings.stateDir, delegated, identity.cwd);
    return delegated;
  }
  if (settings.mode === "headless") {
    throw new ConfirmationError(
      "confirmation_required",
      `${named(identity)} ${JSON.stringify(identity.argv)} (hash ${identity.hash}) is not in settings.commands.approved; headless settings run only commands listed there`,
      asked,
    );
  }
  const request = commandRequest(identity);
  if (gate.prompt) {
    if (!(await gate.prompt.confirm(request))) {
      throw new ConfirmationError(
        "confirmation_declined",
        `${named(identity)} ${JSON.stringify(identity.argv)} was declined`,
        asked,
      );
    }
    await writeApproval(settings.configDir, identity, gate.prompt.method);
    return step(gate.prompt.method);
  }
  await savePending(settings.stateDir, request);
  if (settings.githubApproval !== undefined) {
    const github = await confirmOnGithub(
      request,
      settings.githubApproval,
      asked,
      settings.stateDir,
    );
    await writeApproval(settings.configDir, identity, "github", github);
    return { ...step("github"), github };
  }
  throw new ConfirmationError(
    "confirmation_required",
    `${named(identity)} ${JSON.stringify(identity.argv)} in ${identity.cwd} needs approval; run: ${asked.confirmCommand}`,
    asked,
  );
}

/** The gate of a library call given none: the developer settings, and no one to ask. */
export function defaultGate(): ApprovalGate {
  return { settings: loadSettings() };
}

/**
 * The program a command starts. On Windows a bare `argv[0]` is resolved through PATH and PATHEXT
 * only, never the cwd, whose program no hash covers: one found only in the cwd is refused (exit 2
 * `command_refused`); a path is resolved against the cwd. A `.cmd` or `.bat` result is refused
 * (exit 2 `command_refused`): a shim runs through cmd.exe, a shell. Elsewhere `argv[0]` is
 * returned as is, unless `search`: then a bare `argv[0]` becomes the first file of that name on
 * PATH this process may execute, as the shell finds it (a relative PATH directory resolved against
 * the cwd), returned as an absolute path, else stays as is.
 */
export function resolveProgram(
  argv0: string,
  cwd: string,
  options: { platform?: string; env?: Env; search?: boolean } = {},
): string {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") {
    if (options.search !== true || argv0.includes("/")) return argv0;
    const dirs = (searchPath(options.env) ?? "").split(":").filter(Boolean);
    // A relative PATH directory names one under the cwd the program starts in, as the shell finds it.
    return dirs.map((dir) => resolve(cwd, dir, argv0)).find(isExecutable) ?? argv0;
  }
  const search = windowsSearchPath(options.env);
  const exts = (search.pathext ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter(Boolean)
    .map((e) => e.toLowerCase());
  const bare = !(/[\\/]/.test(argv0) || win32.isAbsolute(argv0));
  const bases = bare
    ? (search.path ?? "")
        .split(";")
        .filter(Boolean)
        .map((dir) => win32.join(dir, argv0))
    : [win32.resolve(cwd, argv0)];
  const hasExt = exts.includes(win32.extname(argv0).toLowerCase());
  const candidatesOf = (base: string) => (hasExt ? [base] : exts.map((ext) => base + ext));
  for (const base of bases) {
    const found = candidatesOf(base).find(isFile);
    if (found === undefined) continue;
    if (/\.(cmd|bat)$/i.test(found)) {
      throw new CommandRefusedError(
        `"${argv0}" resolves to ${found}, a .cmd or .bat shim, which runs through a shell; name the program itself, for example ["node", "<script>"]`,
      );
    }
    return found;
  }
  // Not on PATH: Windows would start a program of that name from the cwd, which no hash covers.
  const local = bare ? candidatesOf(win32.join(cwd, argv0)).find(isFile) : undefined;
  if (local !== undefined) {
    throw new CommandRefusedError(
      `"${argv0}" is not on PATH and resolves to ${local} in the command's directory, which its approval does not cover; name the program by its path`,
    );
  }
  return argv0;
}
