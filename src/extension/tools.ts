/**
 * A pack's tools (docs/extensions.md#tools): the programs a pack declares (`Extension.tools`) and
 * runs only through the `run` its preset's context holds. Each run is identified by bytes: the
 * sha256 of the executable (at the path the pack's settings hold, never a profile's), of every file
 * the argv names, wherever it lives, and the argv itself, relative to the scratch directory; the
 * approval's project is the game project. Nothing runs before the approval (src/approvals.ts) holds,
 * not even `--version`. A tool runs in a scratch directory core makes outside the project, without
 * any key variable, from the data the pack passes in: target files reach it only as that data. Its
 * outputs are the files it leaves there, which the preset returns for core's usual path checks.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  CommandRefusedError,
  identityOf,
  projectOf,
  requireApproval,
  type ApprovalGate,
  type ApprovalMethod,
  type CommandIdentity,
} from "../approvals.ts";
import { InputError } from "../errors.ts";
import { extensionOf } from "../extensions/errors.ts";
import type { RegisteredTool } from "../extensions/registry.ts";
import { keyFreeEnv, redact } from "../redact.ts";

/** A tool run as the hand-off records it beside the files its preset wrote. */
export interface ToolStep {
  kind: "tool";
  /** The tool id, `<name>:<id>`. */
  tool: string;
  /** The approval's hash: of the tool id, argv, the scratch cwd and every hashed file. */
  hash: string;
  method: ApprovalMethod;
  /** For method `delegated`: the command run, who delegated it, the scope and the client. */
  argv?: string[];
  delegatedBy?: string;
  scope?: "command";
  client?: string;
  selfReported?: true;
}

/** What a pack passes one run. */
export interface ToolRunOptions {
  /** The arguments after the executable, relative to the scratch directory. */
  args: string[];
  /**
   * Files written into scratch before the run, by `/`-separated path relative to it: the only way
   * target data reaches a tool.
   */
  files?: Record<string, Uint8Array | string>;
  /** How long the tool may run; 10 minutes when absent. */
  timeoutMs?: number;
  /** Bytes written to the tool's standard input, which is then closed. */
  stdin?: Uint8Array;
  /**
   * The tool's per-user config, data and cache directories (`APPDATA`, `LOCALAPPDATA`,
   * `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`) point into a new directory of this run,
   * removed after it: concurrent runs share no settings file, and the user's own are untouched.
   */
  ownConfig?: boolean;
}

/** A file the tool left in scratch, new or changed from what the pack passed in. */
export interface ToolOutputFile {
  /** `/`-separated, relative to scratch. */
  path: string;
  content: Uint8Array;
}

export interface ToolResult {
  exitCode: number;
  /** Redacted. */
  stdout: string;
  /** Redacted. */
  stderr: string;
  files: ToolOutputFile[];
  step: ToolStep;
}

/** Runs a declared tool of the pack; refused for any id the pack does not declare. */
export type ToolRunner = (tool: string, options: ToolRunOptions) => Promise<ToolResult>;

/** What a runner is bound to. */
export interface ToolScope {
  /** The extension name of the pack whose code runs (its preset's prefix). */
  pack: string | undefined;
  /** Every tool the loaded packs declare. */
  tools: ReadonlyMap<string, RegisteredTool> | undefined;
  gate: ApprovalGate;
  /** The game project's directory: the approval's project, and where scratch never is. */
  projectDir: string;
  /** Receives each run's step once it is approved. */
  onStep?: (step: ToolStep) => void;
}

const TIMEOUT_MS = 600_000;
const MAX_BUFFER = 64 * 1024 * 1024;
/** The cwd a tool identity records: scratch is a new directory each run. */
export const SCRATCH_CWD = "<scratch>";

const toPosix = (path: string) => path.split(sep).join("/");
const sha256Hex = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

function isInside(path: string, dir: string): boolean {
  const rel = relative(dir, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function declaredTool(scope: Pick<ToolScope, "pack" | "tools">, tool: string): RegisteredTool {
  const declared = scope.tools?.get(tool);
  if (declared === undefined || scope.pack === undefined || declared.pack !== scope.pack) {
    throw new CommandRefusedError(
      `the tool ${JSON.stringify(tool)} is not one ${scope.pack === undefined ? "this code" : `pack "${scope.pack}"`} declares; a pack runs only the tools its extension lists under tools`,
    );
  }
  return declared;
}

export function checkPresetTools(
  preset: { name: string; requiredTools?: readonly string[] },
  tools: ToolScope["tools"],
): void {
  const pack = extensionOf(preset.name);
  for (const id of preset.requiredTools ?? []) toolExecutable(declaredTool({ pack, tools }, id));
}

/** The runner for the pack `scope.pack`: only that pack's declared tools run. */
export function toolRunner(scope: ToolScope): ToolRunner {
  return async (tool, options) => runTool(declaredTool(scope, tool), options, scope);
}

/** A runner that refuses every tool, for code that runs no program (the conformance suite). */
export function refusingToolRunner(why: string): ToolRunner {
  return (tool) => Promise.reject(new CommandRefusedError(`the tool ${tool} is refused: ${why}`));
}

/** The runner a preset's context holds: its own pack's tools, in the hand-off's project. */
export function presetToolRunner(presetName: string, scope: Omit<ToolScope, "pack">): ToolRunner {
  return toolRunner({ ...scope, pack: extensionOf(presetName) });
}

/**
 * The executable a tool's settings name: an absolute path to a file, by its real path. Refused
 * (exit 2 `command_refused`) otherwise, and on Windows when it is a `.cmd` or `.bat` shim.
 */
export function toolExecutable(tool: RegisteredTool, platform = process.platform): string {
  const where = tool.where ?? `extensionSettings["${tool.package}"].${tool.setting}`;
  const value = tool.settings[tool.setting];
  if (typeof value !== "string" || value === "" || !isAbsolute(value))
    throw new CommandRefusedError(
      `the tool ${tool.id} runs the executable at ${where} in the developer settings, which must be an absolute path; got ${JSON.stringify(value ?? null)}`,
    );
  if (!isFile(value))
    throw new CommandRefusedError(
      `the tool ${tool.id}'s executable ${value} (${where}) is not a file`,
    );
  const real = realpathSync.native(value);
  if (platform === "win32" && /\.(cmd|bat)$/i.test(real))
    throw new CommandRefusedError(
      `the tool ${tool.id}'s executable ${real} is a .cmd or .bat shim, which runs through a shell; name the program itself`,
    );
  return real;
}

/** The kind of entry at `path`, following links; undefined when there is none. */
function kindOf(path: string): "file" | "dir" | undefined {
  try {
    const stat = statSync(path);
    return stat.isFile() ? "file" : stat.isDirectory() ? "dir" : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The paths an argument names: the argument itself, and the value after the first `=` of an
 * option such as `--script=build.gd`.
 */
function namedPaths(arg: string): string[] {
  const eq = arg.indexOf("=");
  return eq > 0 && eq < arg.length - 1 ? [arg, arg.slice(eq + 1)] : [arg];
}

/**
 * The identity of one run: kind `tool`, the tool id, argv `[executable, ...args]` with the args as
 * given (relative to scratch), cwd `<scratch>`, and the sha256 of the executable and of every
 * file the argv names: an argument, or the value after an option's `=`, that is a regular file,
 * and every file under one that is a directory (such as `--path .`). Inside scratch a file is
 * keyed by its `/` path there, elsewhere by its real absolute path. A file the pack passes in
 * `files` is hashed like any other file the argv names, directly or under a named directory: a
 * script cannot sit unhashed beside the data. A link inside a named directory is refused, since
 * what it reaches could change unhashed. Its project is the game project. Reads
 * bytes only; runs nothing.
 */
export function toolIdentity(input: {
  tool: string;
  executable: string;
  args: readonly string[];
  scratch: string;
  projectDir: string;
}): CommandIdentity {
  const scratch = realpathSync.native(input.scratch);
  const files: Record<string, string> = {};
  const keyOf = (real: string) =>
    isInside(real, scratch) ? toPosix(relative(scratch, real)) : toPosix(real);
  const hash = (path: string) => {
    const real = realpathSync.native(path);
    files[keyOf(real)] = sha256Hex(readFileSync(real));
  };
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink())
        throw new CommandRefusedError(
          `the tool ${input.tool}'s argv names the directory holding the link ${path}; a tool's files are hashed by their bytes, so a named directory may hold no link`,
        );
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) hash(path);
    }
  };
  hash(input.executable);
  for (const arg of input.args) {
    for (const named of namedPaths(arg)) {
      if (named === "") continue;
      const path = isAbsolute(named) ? named : resolve(scratch, named);
      const kind = kindOf(path);
      if (kind === "file") hash(path);
      else if (kind === "dir") walk(realpathSync.native(path));
    }
  }
  return identityOf(
    {
      kind: "tool",
      tool: input.tool,
      argv: [toPosix(input.executable), ...input.args],
      cwd: SCRATCH_CWD,
      files,
    },
    projectOf(input.projectDir),
  );
}

/** A scratch-relative path a pack names for an input: `/`-separated, no `..`, not absolute. */
function scratchPath(scratch: string, path: string): string {
  const parts = path.split("/");
  if (
    path === "" ||
    isAbsolute(path) ||
    path.includes("\\") ||
    parts.some((p) => p === "" || p === "." || p === "..")
  )
    throw new InputError(
      `a tool input path must be "/"-separated and relative to scratch, without "." or ".."; got ${JSON.stringify(path)}`,
    );
  return join(scratch, ...parts);
}

/** Every regular file under `dir` (links and other entries skipped), by `/` path relative to it. */
async function listFiles(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await listFiles(join(dir, entry.name), rel)));
    else if (entry.isFile()) out.push(rel);
  }
  return out.sort();
}

function execute(
  program: string,
  args: string[],
  cwd: string,
  timeout: number,
  stdin?: Uint8Array,
  configDir?: string,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const env = keyFreeEnv();
  if (configDir !== undefined) {
    for (const [name, sub] of [
      ["APPDATA", "config"],
      ["LOCALAPPDATA", "local"],
      ["XDG_CONFIG_HOME", "config"],
      ["XDG_DATA_HOME", "data"],
      ["XDG_CACHE_HOME", "cache"],
    ] as const)
      env[name] = join(configDir, sub);
  }
  return new Promise((done, fail) => {
    const child = execFile(
      program,
      args,
      { cwd, env, timeout, maxBuffer: MAX_BUFFER, windowsHide: true, shell: false },
      (error, stdout, stderr) => {
        if (error === null) return done({ exitCode: 0, stdout, stderr });
        const code = (error as { code?: unknown }).code;
        if (typeof code === "number" && !(error as { killed?: boolean }).killed)
          return done({ exitCode: code, stdout, stderr });
        fail(
          new InputError(redact(`the tool ${program} did not finish: ${error.message}`), {
            cause: error,
          }),
        );
      },
    );
    if (stdin !== undefined) {
      // A tool that exits before reading all of its input closes the pipe; its exit code says why.
      child.stdin?.on("error", () => {});
      child.stdin?.end(stdin);
    }
  });
}

/**
 * Runs one declared tool: makes scratch outside the project, writes the pack's inputs into it,
 * builds the run's identity, requires its approval, runs it there with the key-free environment,
 * reads back the files it left and removes scratch.
 */
export async function runTool(
  tool: RegisteredTool,
  options: ToolRunOptions,
  scope: Pick<ToolScope, "gate" | "projectDir" | "onStep">,
): Promise<ToolResult> {
  if (!Array.isArray(options.args) || !options.args.every((a) => typeof a === "string"))
    throw new InputError(`the args of tool ${tool.id} must be a list of strings`);
  const executable = toolExecutable(tool);
  const project = projectOf(scope.projectDir);
  const scratch = realpathSync.native(await mkdtemp(join(tmpdir(), "assetgrove-tool-")));
  let configDir: string | undefined;
  try {
    if (isInside(scratch, project))
      throw new CommandRefusedError(
        `the scratch directory ${scratch} is inside the game project ${project}; a tool never runs there (set TMPDIR outside the project)`,
      );
    const inputs = new Map<string, string>();
    for (const [path, content] of Object.entries(options.files ?? {})) {
      const full = scratchPath(scratch, path);
      const bytes = typeof content === "string" ? Buffer.from(content) : content;
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, bytes);
      inputs.set(path, sha256Hex(bytes));
    }
    const identity = toolIdentity({
      tool: tool.id,
      executable,
      args: options.args,
      scratch,
      projectDir: project,
    });
    const approval = await requireApproval(identity, scope.gate);
    const { kind: _kind, tool: _tool, ...approved } = approval;
    const step: ToolStep = { kind: "tool", tool: tool.id, ...approved };
    scope.onStep?.(step);
    if (options.ownConfig === true) {
      configDir = realpathSync.native(await mkdtemp(join(tmpdir(), "assetgrove-tool-config-")));
      for (const sub of ["config", "local", "data", "cache"])
        await mkdir(join(configDir, sub), { recursive: true });
    }
    const ran = await execute(
      executable,
      options.args,
      scratch,
      options.timeoutMs ?? TIMEOUT_MS,
      options.stdin,
      configDir,
    );
    const files: ToolOutputFile[] = [];
    for (const path of await listFiles(scratch)) {
      const content = new Uint8Array(await readFile(join(scratch, ...path.split("/"))));
      if (inputs.get(path) === sha256Hex(content)) continue;
      files.push({ path, content });
    }
    return {
      exitCode: ran.exitCode,
      stdout: redact(ran.stdout),
      stderr: redact(ran.stderr),
      files,
      step,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
    if (configDir !== undefined) await rm(configDir, { recursive: true, force: true });
  }
}
