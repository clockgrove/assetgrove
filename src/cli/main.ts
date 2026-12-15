import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Readable, Writable } from "node:stream";
import { EXIT, EXIT_MEANING } from "../errors.ts";
import { InputError } from "../errors.ts";
import { commands } from "../commands/registry.ts";
import { createRunContext, settingsScope } from "../commands/context.ts";
import {
  availableCommands,
  commandUsage,
  errorOutcome,
  parseCommandLine,
  runCommand,
} from "../commands/runner.ts";
import { resultDocument } from "../commands/result.ts";
import { ttyPort } from "../confirm/prompt.ts";
import type { CommandSpec, Outcome } from "../commands/types.ts";
import { WORK_ITEM_ENV } from "../spend.ts";

/** The guide an agent follows with a developer new to Assetgrove, as the package ships it. */
export const FIRST_RUN_GUIDE = fileURLToPath(
  new URL("../../skills/assetgrove/references/first-run.md", import.meta.url),
);

/**
 * The CLI's own help: every command `listed` (core's, and each slot command whose slot is
 * filled; core's alone by default) with its summary, the options, spend and exits.
 */
export function mainUsage(
  listed: readonly CommandSpec[] = availableCommands(commands, undefined),
): string {
  const width = Math.max(...listed.map((c) => c.name.length));
  const exits = Object.entries(EXIT_MEANING).map(([exit, meaning]) => `${exit} ${meaning}`);
  return [
    "Usage: assetgrove <command> [options]",
    "",
    `An agent setting Assetgrove up for someone new to it follows ${FIRST_RUN_GUIDE}.`,
    "",
    "Commands:",
    ...listed.map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`),
    "",
    "Options:",
    "  --json       print exactly one JSON document on stdout (logs stay on stderr)",
    "  --help, -h   print usage; with a command, that command's usage",
    "  --version    print the version",
    "",
    "Spend: the developer settings cap every run (caps.runUsd; --cap may only lower it), and every",
    "paid call reserves against the ledger <stateDir>/spend.jsonl: a daily cap (caps.dailyUsd) and,",
    `with --work-item or ${WORK_ITEM_ENV}, a work-item cap (caps.workItemUsd). A call that would`,
    "cross a cap, or a paid provider with no declared limit, is refused with exit 3.",
    "",
    `Exit codes: ${exits.join(", ")}.`,
    "Run `assetgrove <command> --help` for a command's options.",
  ].join("\n");
}

function version(): string {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  return pkg.version;
}

/** The streams one CLI run reads and writes; a stream whose `isTTY` is true is a terminal. */
export interface CliIo {
  stdout: Writable;
  stderr: Writable;
  stdin: Readable;
}

const isTTY = (stream: Readable | Writable): boolean =>
  (stream as { isTTY?: boolean }).isTTY === true;

const line = (stream: Writable, text: string): void => void stream.write(`${text}\n`);

/** Prints an outcome: the result document with --json, else the human text; returns the exit. */
function emit(io: CliIo, json: boolean, command: string | null, outcome: Outcome): number {
  if (outcome.error) line(io.stderr, outcome.error.message);
  if (json) line(io.stdout, JSON.stringify(resultDocument(command, outcome), null, 2));
  else if (outcome.human) line(io.stdout, outcome.human);
  return outcome.exitCode;
}

/**
 * The commands help lists: a slot command only when the settings load an extension that fills its
 * slot. Settings or extensions that cannot load leave core's commands alone.
 */
async function listedCommands(stderr: Writable): Promise<CommandSpec[]> {
  try {
    const ctx = await createRunContext({ log: () => {}, packLog: (m) => line(stderr, m) });
    return availableCommands(commands, ctx.extensions);
  } catch {
    return availableCommands(commands, undefined);
  }
}

/**
 * Runs one command line on the streams given and returns its exit code: what the process does
 * (`src/cli.ts`) and what a test runs in process (`cli()` in src/testing). The inline prompt is
 * built only when stdin and stderr are both TTYs. An error nothing else handled is written to
 * stderr and exits `internal_error`.
 */
export async function run(argv: readonly string[], io: CliIo): Promise<number> {
  try {
    return await dispatch([...argv], io);
  } catch (error) {
    line(io.stderr, error instanceof Error ? error.message : String(error));
    return EXIT.internal_error;
  }
}

/** Runs one command line on the process's own streams and returns its exit code. */
export function main(argv: string[]): Promise<number> {
  return run(argv, { stdout: process.stdout, stderr: process.stderr, stdin: process.stdin });
}

async function dispatch(argv: string[], io: CliIo): Promise<number> {
  const json = argv.includes("--json");
  // A two-word command (`runs list`) is named by its first two words. One whose second word is a
  // flag (`pick --batch`) is named by its first word and that flag anywhere after it, as any flag.
  const flagged = argv
    .slice(1)
    .findIndex(
      (word) => word.startsWith("--") && commands.some((c) => c.name === `${argv[0]} ${word}`),
    );
  const [first, ...rest] =
    argv[0] !== undefined &&
    argv[1] !== undefined &&
    commands.some((c) => c.name === `${argv[0]} ${argv[1]}`)
      ? [`${argv[0]} ${argv[1]}`, ...argv.slice(2)]
      : flagged >= 0
        ? [`${argv[0]} ${argv[flagged + 1]}`, ...argv.slice(1).filter((_, i) => i !== flagged)]
        : argv;
  if (first === undefined) {
    line(io.stderr, mainUsage());
    return EXIT.invalid_input;
  }
  if (first === "--help" || first === "-h" || first === "help") {
    const listed = await listedCommands(io.stderr);
    const usage = mainUsage(listed);
    const fields = { usage, commands: listed.map((c) => c.name) };
    return emit(io, json, null, { exitCode: 0, fields, human: usage });
  }
  if (first === "--version") {
    line(io.stdout, version());
    return 0;
  }
  const spec = commands.find((c) => c.name === first);
  const name = spec?.name ?? null;
  try {
    if (!spec) throw new InputError(`unknown command "${first}"\n${mainUsage()}`);
    const { args, help } = parseCommandLine(spec, rest);
    if (help) {
      const usage = commandUsage(spec);
      return emit(io, json, name, { exitCode: 0, fields: { usage }, human: usage });
    }
    const prompt =
      isTTY(io.stdin) && isTTY(io.stderr)
        ? ttyPort(io.stdin as NodeJS.ReadStream, io.stderr as NodeJS.WriteStream)
        : undefined;
    const ctx = await createRunContext({
      log: (m) => line(io.stderr, m),
      packLog: (m) => line(io.stderr, m),
      ...(spec.reportsPacks && { tolerantPacks: true }),
      ...(prompt !== undefined && { prompt }),
      ...settingsScope(args),
    });
    // With --json stdout holds one document, so progress events are JSON lines on stderr.
    if (json) ctx.events = (event) => line(io.stderr, JSON.stringify(event));
    return emit(io, json, name, await runCommand(spec, args, ctx));
  } catch (error) {
    return emit(io, json, name, errorOutcome(error));
  }
}
