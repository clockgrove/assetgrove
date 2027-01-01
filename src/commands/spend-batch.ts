import { useLimitLines } from "../use-limits.ts";
/**
 * One spend confirmation for a named list of runs. Each entry is a paid command and
 * its tool arguments, as `estimate` takes them, and is planned by that command's own free plan
 * step, so its request digest is the one the run itself will compute. One request, kind `spend`,
 * whose digest covers every run's command, arguments, request digest, forecast and cap, the order
 * and the total, is confirmed the way any spend is (src/confirm/index.ts). Accepting writes for
 * each run the spend record a single confirmation of it writes,
 * `<configDir>/confirmations/<run digest>.json`, naming the batch. An answer is taken first, by a
 * mark created exclusively beside the batch's record, so it writes its runs' records at most once
 * and the same list then asks again. Nothing else changes where money is spent: a run
 * finds the record of its own digest, binds it to its run directory and consumes it when it
 * finishes (src/runs/execute.ts), and reserves against every cap and limit as any run does. A
 * request that differs from the one listed has another digest and no record: it asks on its own.
 */
import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";
import { ConfirmationError } from "../approvals.ts";
import {
  confirmationPath,
  digestOf,
  gateOf,
  readConfirmation,
  requireConfirmation,
  writeConfirmation,
} from "../confirm/index.ts";
import { delegationFor } from "../confirm/delegation.ts";
import { dollars } from "../confirm/prompt.ts";
import type { KindRequest } from "../confirm/index.ts";
import { InputError } from "../errors.ts";
import { readJson } from "../inputs.ts";
import { spendLedger } from "../providers/index.ts";
import { readRunState } from "../runs/execute.ts";
import { DEFAULT_ROUND } from "../runs/plan.ts";
import { limitLabel } from "../spend.ts";
import type { AssetSpec, ConfirmationRecord } from "../types.ts";
import { estimateOutcome } from "./estimate.ts";
import { classify, failureOutcome, refusal, usd } from "./result.ts";
import { flagName } from "./runner.ts";
import type { Failure, Outcome, RunContext, WorkPlan } from "./types.ts";
import { defineCommand } from "./types.ts";

/** The `command` of a batch's request body and of its record. */
export const SPEND_BATCH = "spend batch";

/** One entry of the list: a paid command and its tool arguments, as `estimate` takes them. */
export interface BatchRun {
  command: string;
  args: Record<string, unknown>;
}

/** An entry planned: its request as the run itself will compute it, and where it would run. */
interface PlannedRun extends BatchRun {
  jobs: WorkPlan["jobs"];
  tool: string | null;
  /** What the run is of, for the line a person reads: its `subject`, or its spec's. */
  subject?: string;
  digest: string;
  runDir: string;
  forecastUsd: number;
  capUsd: number;
  paid: boolean;
  inputs: Record<string, string>;
}

interface SpendBatchArgs {
  /** The CLI's list: a JSON file. */
  file?: string;
  /** The tool's list. */
  runs?: unknown;
  providerScript?: string;
}

/** Why a planned entry cannot be listed: the refusal's `entry.reason`. */
type Reason = "free" | "finished" | "confirmed" | "started" | "duplicate" | "unshowable";

class Unlistable extends InputError {
  readonly reason: Reason;
  constructor(reason: Reason, message: string) {
    super(message);
    this.reason = reason;
  }
}

/** A refusal of one entry: its place in the list (from 0), its code and message. */
class RunError extends Error {
  readonly index: number;
  readonly entry: BatchRun;
  readonly code: Failure["code"];
  readonly reason: Reason | undefined;
  constructor(
    index: number,
    entry: BatchRun,
    failure: Pick<Failure, "code" | "message">,
    reason?: Reason,
  ) {
    super(`run ${index + 1} (${entry.command}): ${failure.message}`);
    this.index = index;
    this.entry = entry;
    this.code = failure.code;
    this.reason = reason;
  }
}

/** The list, checked: each entry exactly `{command, args}`; nothing open-ended has a field. */
export function batchRuns(value: unknown): BatchRun[] {
  const shape = "a non-empty list of {command, args} entries, one per run";
  if (!Array.isArray(value) || value.length === 0)
    throw new InputError(`a spend batch is ${shape}`);
  return value.map((entry: unknown, i) => {
    const at = `run ${i + 1}`;
    if (entry === null || typeof entry !== "object" || Array.isArray(entry))
      throw new InputError(`${at} is not an object {command, args}: a spend batch is ${shape}`);
    const { command, args, ...rest } = entry as Record<string, unknown>;
    const extra = Object.keys(rest)[0];
    if (extra !== undefined)
      throw new InputError(`${at} has "${extra}": an entry is one run, {command, args}, no more`);
    if (typeof command !== "string" || command === "")
      throw new InputError(`${at} names no command`);
    if (args === null || typeof args !== "object" || Array.isArray(args))
      throw new InputError(`${at}: args must be the ${command} tool's arguments, a JSON object`);
    return { command, args: args as Record<string, unknown> };
  });
}

/**
 * What must not reach the lines a person is shown: a character that could erase or redraw them (an
 * escape, a line break), and a run of spaces, which a narrow screen wraps into what reads as a
 * line of its own.
 */
const UNSHOWABLE = /[\p{Cc}\p{Cf}\u2028\u2029]|\s{2}/u;

/** Whether any text in a value (a string, or a list's or object's) is unshowable, as it was given. */
const unshowable = (value: unknown): boolean =>
  typeof value === "string"
    ? UNSHOWABLE.test(value)
    : value !== null && typeof value === "object" && Object.values(value).some(unshowable);

/** Text shown bare: words of letters, digits and path punctuation, one space apart. */
const PLAIN = /^[\p{L}\p{N}._/\\:~@+=-]+( [\p{L}\p{N}._/\\:~@+=-]+)*$/u;

/** A value as shown: plain text bare, anything else as JSON, so where it ends cannot be faked. */
const shown = (value: unknown): string =>
  typeof value === "string" && PLAIN.test(value) ? value : JSON.stringify(value);

/** Arguments no request digest covers (where a run is staged and counted): not confirmed, not shown. */
const UNCOVERED: ReadonlySet<string> = new Set(["runs", "workItem"]);

/** A path inside `here`, the directory this call runs in, as it reads from there; else as given. */
function fromHere(value: unknown, here: string | undefined): unknown {
  if (here === undefined || typeof value !== "string" || !isAbsolute(value)) return value;
  const inside = relative(here, value);
  return inside === "" || inside.startsWith("..") || isAbsolute(inside) ? value : inside;
}

/**
 * A run's one line: its forecast and cap, then what it is (the command, its subject and any flag
 * it sets), then its other arguments, each placed by `place` (a path as it is shown). `every`
 * names the arguments said once for the whole list, which the line leaves out.
 */
function runLine(
  run: PlannedRun,
  place: (value: unknown) => unknown,
  every: ReadonlySet<string>,
): string {
  const flags: string[] = [];
  const rest: string[] = [];
  // Numbers before text, so the file paths come last.
  const short = (value: unknown) => (typeof value === "number" ? 0 : 1);
  const given = Object.entries(run.args).sort(([, a], [, b]) => short(a) - short(b));
  for (const [name, value] of given) {
    if (UNCOVERED.has(name) || every.has(name)) continue;
    if (name === "subject" && value === run.subject) continue;
    if (value === true) flags.push(`--${flagName(name)}`);
    else {
      const values = Array.isArray(value) ? value : [value];
      rest.push(`${flagName(name)} ${values.map((v) => shown(place(v))).join(", ")}`);
    }
  }
  // The amounts come first: nothing an argument holds can be read as one.
  const amount = `up to ${usd(run.forecastUsd)} (cap $${run.capUsd.toFixed(2)})`;
  const what = [run.command, ...(run.subject !== undefined ? [shown(run.subject)] : []), ...flags];
  return [`${amount} for ${what.join(" ")}`, ...rest].join("; ");
}

/** What an entry is of: its `subject` argument, else the subject or asset id of the spec it names. */
async function subjectOf(args: Record<string, unknown>): Promise<string | undefined> {
  if (typeof args["subject"] === "string") return args["subject"];
  if (typeof args["spec"] !== "string") return undefined;
  try {
    const spec = (await readJson<AssetSpec>(args["spec"])).value;
    const subject = spec.subject ?? spec.assetId;
    return typeof subject === "string" ? subject : undefined;
  } catch {
    return undefined;
  }
}

/** Plans one entry with its command's own plan step; a refusal of it names the entry. */
async function planRun(
  entry: BatchRun,
  i: number,
  ctx: RunContext,
  providerScript: string | undefined,
): Promise<PlannedRun> {
  const { spec, outcome } = await estimateOutcome(entry.command, entry.args, ctx, {
    providerScript,
  });
  // Over its run cap, or over what a ledger limit has left: refused as its own dry run is.
  if (outcome.error !== undefined) throw new RunError(i, entry, outcome.error);
  const f = outcome.fields as unknown as WorkPlan;
  const round = typeof entry.args["round"] === "number" ? entry.args["round"] : DEFAULT_ROUND;
  const { inputs, options, jobs, forecastUsd, capUsd, policyTextSha256, digest } = f;
  const body = {
    command: spec.name,
    round,
    inputs,
    options,
    jobs,
    forecastUsd,
    capUsd,
    policyTextSha256,
  };
  // The digest is the run's own or nothing is asked: a batch never covers a request it made up.
  if (typeof digest !== "string" || digestOf(body) !== digest)
    throw new Error(`the ${spec.name} plan step's fields do not make its request digest`);
  if (!f.paid && !(forecastUsd > 0))
    throw new Unlistable("free", "it spends nothing and needs no confirmation: leave it out");
  if (readRunState(f.runDir)?.status === "finished")
    throw new Unlistable("finished", `it already finished in ${f.runDir}: leave it out`);
  const record = await readConfirmation(ctx.settings.configDir, "spend", digest);
  // A confirmation a person already gave is never replaced, least of all a started run's.
  if (record !== undefined && record.run?.consumedAt === undefined)
    throw record.run === undefined
      ? new Unlistable("confirmed", "its spend is already confirmed: call it now and leave it out")
      : new Unlistable(
          "started",
          `its spend is already confirmed and its run started in ${record.run.runDir}: call it again to resume there, and leave it out`,
        );
  const subject = await subjectOf(entry.args);
  return {
    command: spec.name,
    tool: spec.tool,
    args: entry.args,
    ...(subject !== undefined && { subject }),
    digest,
    runDir: f.runDir,
    forecastUsd,
    capUsd,
    jobs,
    paid: f.paid,
    inputs,
  };
}

/**
 * The batch's request: every entry planned now, then one request whose body lists each run's
 * command, arguments, request digest, forecast and cap in the order given, and the total. What a
 * person is shown is made here from the same runs: one line per run and the total on its own.
 * Two things shorten the lines and change nothing the digest covers: a path inside the directory
 * this call runs in is shown from there (`paths` names that directory), and a text argument every
 * run names alike, such as the bible, is said once (`every run`).
 * An entry that cannot be planned, spends nothing, is already confirmed or finished, or is listed
 * twice throws a RunError.
 */
export async function spendBatchRequest(
  entries: readonly BatchRun[],
  ctx: RunContext,
  providerScript?: string,
): Promise<{ request: KindRequest; runs: PlannedRun[]; totalUsd: number }> {
  const runs: PlannedRun[] = [];
  for (const [i, entry] of entries.entries()) {
    try {
      const run = await planRun(entry, i, ctx, providerScript);
      const earlier = runs.findIndex((r) => r.digest === run.digest);
      if (earlier >= 0)
        throw new Unlistable(
          "duplicate",
          `it is the same request as run ${earlier + 1}: list each run once`,
        );
      if (unshowable(run.args) || unshowable(run.subject))
        throw new Unlistable(
          "unshowable",
          "an argument holds a control character or a run of spaces, so it cannot be shown",
        );
      runs.push(run);
    } catch (error) {
      if (error instanceof RunError) throw error;
      const reason = error instanceof Unlistable ? error.reason : undefined;
      throw new RunError(i, entry, classify(error), reason);
    }
  }
  const limits = useLimitLines(runs.flatMap((run) => run.jobs));
  const totalUsd = runs.reduce((sum, run) => sum + run.forecastUsd, 0);
  const body = {
    command: SPEND_BATCH,
    runs: runs.map(({ command, args, digest, forecastUsd, capUsd }) => ({
      command,
      args,
      digest,
      forecastUsd,
      capUsd,
    })),
    forecastUsd: totalUsd,
  };
  const id = digestOf(body);
  const here = unshowable(process.cwd()) ? undefined : process.cwd();
  let shortened = false as boolean;
  const place = (value: unknown) => {
    const placed = fromHere(value, here);
    if (placed !== value) shortened = true;
    return placed;
  };
  const [first, ...others] = runs;
  const alike = Object.entries(others.length > 0 ? (first?.args ?? {}) : {}).filter(
    ([name, value]) =>
      typeof value === "string" &&
      name !== "subject" &&
      !UNCOVERED.has(name) &&
      others.every((run) => run.args[name] === value),
  );
  const every = new Set(alike.map(([name]) => name));
  const lines = Object.fromEntries(
    runs.map((run, i) => [`run ${i + 1}`, runLine(run, place, every)]),
  );
  const everyRun = alike.map(([name, value]) => `${flagName(name)} ${shown(place(value))}`);
  // The total is a sum, not a budget: each run reserves against every limit when it runs.
  const paidUsd = runs.reduce((sum, run) => sum + (run.paid ? run.forecastUsd : 0), 0);
  const short = spendLedger(ctx, ctx.workItem)
    .status()
    .limits.find((l) => paidUsd > l.remainingUsd + 1e-9);
  return {
    runs,
    totalUsd,
    request: {
      kind: "spend",
      ...(limits.length && { terms: limits }),
      id,
      question: `Spend about ${dollars(totalUsd)} on ${runs.length} run${runs.length === 1 ? "" : "s"}?`,
      points: [
        ...runs.map(
          (run, i) =>
            `Run ${i + 1}: ${run.command}${run.subject !== undefined ? ` ${run.subject}` : ""}, about ${dollars(run.forecastUsd)}`,
        ),
        ...(short
          ? [
              `Only ${dollars(short.remainingUsd)} is left under the ${short.limit} limit; a run that does not fit is refused`,
            ]
          : []),
      ],
      summary: `${runs.length} run${runs.length === 1 ? "" : "s"} would spend up to ${usd(totalUsd)} in total, each as listed`,
      details: {
        ...lines,
        ...(limits.length && { useLimits: limits }),
        total: `up to ${usd(totalUsd)}`,
        ...(everyRun.length > 0 && { "every run": everyRun.join("; ") }),
        ...(shortened && { paths: `relative to ${shown(here)}` }),
        ...(short && {
          limit: `only ${usd(short.remainingUsd)} is left under the ${limitLabel(short)}: a run that does not fit is refused`,
        }),
        digest: id,
      },
      body,
    },
  };
}

/** What the result and a refusal say of each run: the call to make now, and what was planned. */
function listed(runs: readonly PlannedRun[]) {
  return runs.map((r, i) => ({
    run: i + 1,
    command: r.command,
    ...(r.tool !== null && { tool: r.tool }),
    args: r.args,
    digest: r.digest,
    runDir: r.runDir,
    forecastUsd: r.forecastUsd,
    capUsd: r.capUsd,
  }));
}

const NEXT =
  "Call each run now with its command and args, in any order, and start every one before any pick. A run whose inputs, options, price or cap change before it starts is not covered: it asks for its own confirmation.";

const STANDING =
  "No list confirmation is needed, and none is recorded: the headless settings or the spend delegation confirm each run as it runs. Call each run with its command and args.";

const RETRY =
  "Once a person has confirmed the list (its form, or `assetgrove confirm <batch>` at a terminal), run spend batch again with the same list: that writes each run's spend record.";

/**
 * Takes a batch's answer for this call alone. The mark is created exclusively, so one answer
 * writes its runs' records at most once, whatever was interrupted or runs beside this call: a
 * second taker gets false, and the list asks again.
 */
async function claim(configDir: string, answer: ConfirmationRecord): Promise<boolean> {
  const at = String(answer.at).replace(/\W/g, "");
  const mark = `${confirmationPath(configDir, answer.digest)}.${at}.used`;
  try {
    await writeFile(mark, "", { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code === "EEXIST") return false;
    throw error;
  }
}

/** Plans the list, asks once, then writes each run's own spend record. */
async function runBatch(
  entries: BatchRun[],
  ctx: RunContext,
  providerScript: string | undefined,
): Promise<Outcome> {
  const { configDir } = ctx.settings;
  let planned: Awaited<ReturnType<typeof spendBatchRequest>>;
  try {
    planned = await spendBatchRequest(entries, ctx, providerScript);
  } catch (error) {
    if (!(error instanceof RunError)) throw error;
    const { index, entry, reason } = error;
    const named = { run: index + 1, ...entry, ...(reason !== undefined && { reason }) };
    return refusal(error.code, error.message, { entry: named }, "");
  }
  const { request, runs, totalUsd } = planned;
  const fields = { batch: request.id, totalUsd, runs: listed(runs), request: request.details };
  // Headless settings and a spend delegation answer each run as it runs. A list they answered
  // ahead would leave records that outlive them, so under either nothing is asked or recorded.
  const standing =
    ctx.settings.mode === "headless"
      ? "headless"
      : delegationFor(ctx.settings, "spend") !== undefined
        ? "delegated"
        : undefined;
  if (standing !== undefined)
    return {
      exitCode: 0,
      fields: { ...fields, standing, next: STANDING },
      human: `nothing to confirm (${standing}): ${STANDING}`,
    };
  // A record `assetgrove confirm` wrote answers once: this call takes it before any run's record
  // is written, so an interrupted or second call finds it used and the list asks again.
  const stored = await readConfirmation(configDir, "spend", request.id);
  let confirmation: ConfirmationRecord;
  if (stored !== undefined && (await claim(configDir, stored))) confirmation = stored;
  else {
    try {
      confirmation = await requireConfirmation(request, gateOf(ctx), { fresh: true });
    } catch (error) {
      if (!(error instanceof ConfirmationError)) throw error;
      return { ...failureOutcome(error), fields: { ...fields, next: RETRY }, human: "" };
    }
    // Planned again after the answer, whatever asked: a list that changed meanwhile is refused.
    const taken = await claim(configDir, confirmation);
    const again = await spendBatchRequest(entries, ctx, providerScript).catch(() => undefined);
    if (!taken || again?.request.id !== request.id)
      return refusal(
        "plan_changed",
        "the list changed while it was being confirmed (an input, a price, a cap, or a run confirmed or finished meanwhile), or another call took the answer: this call confirmed no run; run spend batch again",
        fields,
        "",
      );
  }
  const batch = (i: number) => ({ id: request.id, run: i + 1, of: runs.length, totalUsd });
  const records: (string | undefined)[] = [];
  for (const [i, run] of runs.entries()) {
    const own = await readConfirmation(configDir, "spend", run.digest);
    // Confirmed on its own in the moment since the list was planned: that record stays.
    if (own !== undefined && own.run?.consumedAt === undefined) continue;
    records[i] = await writeConfirmation(configDir, {
      ...confirmation,
      digest: run.digest,
      forecastUsd: run.forecastUsd,
      capUsd: run.capUsd,
      inputs: run.inputs,
      command: run.command,
      batch: batch(i),
    });
  }
  const issued: ConfirmationRecord = {
    ...confirmation,
    runs: runs.map(({ command, digest, forecastUsd, capUsd }) => ({
      command,
      digest,
      forecastUsd,
      capUsd,
    })),
    issuedAt: new Date().toISOString(),
  };
  await writeConfirmation(configDir, issued);
  return {
    exitCode: 0,
    fields: {
      ...fields,
      runs: fields.runs.map((run, i) => ({
        ...run,
        ...(records[i] !== undefined && { record: records[i], batch: batch(i) }),
      })),
      confirmation: issued,
      next: NEXT,
    },
    human: [
      `confirmed ${runs.length} run${runs.length === 1 ? "" : "s"}, up to ${usd(totalUsd)} in total (batch ${request.id})`,
      ...Object.entries(request.details).flatMap(([name, value]) =>
        name === "digest" ? [] : [`  ${name}: ${String(value)}`],
      ),
      NEXT,
    ].join("\n"),
  };
}

export const spendBatchCommand = defineCommand<SpendBatchArgs>({
  name: SPEND_BATCH,
  tool: "spend_batch",
  summary:
    "confirm the spend of a named list of paid runs once; start every listed run before any pick",
  details: `Plans each listed run with its command's own free plan step and asks one spend
confirmation for exactly that list. The CLI reads the list from a JSON file; the tool takes it as
runs. Each entry is {command, args}: a paid command and its tool arguments, as estimate takes them,
and nothing else (no amount, count or pattern). One request, whose digest covers every run's
command, arguments, request digest, forecast and cap, their order and the total, shows each run on
one line (its forecast and what it is first) and the total on its own line, with paths inside
the current directory shown from it and a text argument every run shares said once; a person accepts or
declines the list as a whole, through the same form, prompt or \`assetgrove confirm <id>\` as any
spend, and a list that changes while it is being confirmed exits 2 (plan_changed at a form or
prompt, invalid_input from confirm). Accepting writes
each run's own spend record, naming the batch (confirmation.batch in its run.json); it spends and
reserves nothing. Then call each run with its command and args, in any order: it runs without
asking again, once, under every cap and limit as any run (the total is a sum, not a budget). A run
whose inputs, options, price, forecast or cap differ from the listed one is not covered and asks
for its own confirmation. List only runs whose requests exist now and start each before any pick:
a pick rewrites the bible, and a run that needs a pick or another run's result is confirmed when
its request exists. An entry that cannot be planned, spends nothing, is over its cap, is listed
twice, or is already confirmed or finished refuses the whole list, named in error.message and
entry (entry.reason is free, finished, confirmed, started, duplicate or unshowable when it is one
of those): leave it out. Under headless settings or a spend delegation nothing is asked or
recorded (standing names which): each run is confirmed as it runs.`,
  input: {
    type: "object",
    properties: {
      file: {
        type: "string",
        description: "the list: a JSON file holding a list of {command, args}",
        placeholder: "<file.json>",
        cliOnly: true,
      },
      runs: {
        type: "array",
        description:
          "the list, one entry per run whose request exists now: {command, args}, a paid command and its tool arguments as estimate takes them",
        items: {
          type: "object",
          properties: {
            command: { type: "string", description: "the paid command" },
            args: {
              type: "object",
              description: "the command's arguments, as its tool takes them",
            },
          },
          required: ["command", "args"],
          additionalProperties: false,
        },
        toolOnly: true,
      },
      providerScript: {
        type: "string",
        description: "answer every model call from this module instead of a provider",
        placeholder: "<module>",
      },
    },
    additionalProperties: false,
  },
  positionals: [{ name: "file" }],
  effect: { readOnly: false, spends: "never", writes: "settings" },
  confirm: "spend",
  async run(args, ctx) {
    if ((args.file === undefined) === (args.runs === undefined))
      throw new InputError("name the list: a <file.json> on the CLI, runs in the tool");
    let value = args.runs;
    if (args.file !== undefined) {
      try {
        value = JSON.parse(await readFile(args.file, "utf8")) as unknown;
      } catch (error) {
        throw new InputError(`cannot read the list file ${args.file}`, { cause: error });
      }
    }
    return runBatch(batchRuns(value), ctx, args.providerScript ?? ctx.providerScript);
  },
});
