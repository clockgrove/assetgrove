/**
 * Core's CLI for tests (`@clockgrove/assetgrove/testing`): one command line, run in this process
 * through the CLI's own runner (`run` in src/cli/main.ts), or as a child process when the call needs
 * one. Either way stdin is empty and not a TTY, so no one can be asked inline.
 */
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { run } from "../cli/main.ts";
import { keyEnvScope } from "../redact.ts";

export interface CliCallResult {
  code: number;
  stdout: string;
  stderr: string;
  /** The signal that ended a child process, when one did (POSIX; Windows has no signals). */
  signal?: string;
}

export interface CliCallOptions {
  /** The environment the command runs with; this process's when absent. */
  env?: NodeJS.ProcessEnv;
  /** The working directory; this process's when absent. Another directory runs a child process. */
  cwd?: string;
  /**
   * Runs `node src/cli.ts` as a child process: for a test of what only a process shows (an
   * interrupted run, two processes at once, a signal, a lock held by another process).
   */
  process?: boolean;
}

const CLI = fileURLToPath(
  new URL(import.meta.url.endsWith(".ts") ? "../cli.ts" : "../cli.js", import.meta.url),
);

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * Whether the call needs a process of its own: asked for; another working directory; or a
 * provider script with an environment of its own, since this process imports a script once and
 * the module keeps the environment it was first imported under.
 */
function spawns(args: readonly string[], options: CliCallOptions): boolean {
  if (options.process === true) return true;
  if (options.cwd !== undefined && real(options.cwd) !== real(process.cwd())) return true;
  return options.env !== undefined && args.includes("--provider-script");
}

function spawned(args: readonly string[], options: CliCallOptions): Promise<CliCallResult> {
  return new Promise((done) => {
    const child = execFile(
      process.execPath,
      [CLI, ...args],
      {
        cwd: options.cwd ?? process.cwd(),
        env: options.env ?? process.env,
        maxBuffer: 64 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
        const signal = error?.signal ?? undefined;
        done({ code, stdout, stderr, ...(signal !== undefined && { signal }) });
      },
    );
    child.stdin?.end();
  });
}

/** Replaces process.env's variables with `env`'s, in place; the function returned puts them back. */
function swapEnv(env: NodeJS.ProcessEnv): () => void {
  const saved = { ...process.env };
  const assign = (next: NodeJS.ProcessEnv) => {
    for (const name of Object.keys(process.env)) if (!(name in next)) delete process.env[name];
    for (const [name, value] of Object.entries(next)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  assign({ ...env });
  return () => assign(saved);
}

function collector(): { stream: Writable; text: () => string } {
  const chunks: Buffer[] = [];
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      callback();
    },
  });
  return { stream, text: () => Buffer.concat(chunks).toString("utf8") };
}

/** In-process calls run one at a time: the environment and redaction names are process-wide. */
let queue: Promise<unknown> = Promise.resolve();

async function inProcess(args: readonly string[], options: CliCallOptions): Promise<CliCallResult> {
  const restoreEnv = swapEnv(options.env ?? process.env);
  const restoreNames = keyEnvScope();
  const stdout = collector();
  const stderr = collector();
  try {
    const code = await run(args, {
      stdout: stdout.stream,
      stderr: stderr.stream,
      stdin: Readable.from([]),
    });
    return { code, stdout: stdout.text(), stderr: stderr.text() };
  } finally {
    restoreNames();
    restoreEnv();
  }
}

/**
 * Runs one core CLI command line (`args` as typed after `assetgrove`) and returns its exit code
 * and output. It runs in this process, with process.env swapped for `env` during the call and
 * restored after, unless it spawns (see `CliCallOptions`).
 */
export function cli(args: readonly string[], options: CliCallOptions = {}): Promise<CliCallResult> {
  if (spawns(args, options)) return spawned(args, options);
  const result = queue.then(() => inProcess(args, options));
  queue = result.catch(() => undefined);
  return result;
}
