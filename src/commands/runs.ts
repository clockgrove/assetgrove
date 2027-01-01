/**
 * `runs list` and `runs show` (design section 9): what the runs directory holds, read from each
 * run's `request.json`, `state.json`, `run.json` and call journal. Free: no provider call, no
 * ledger entry, no write. `runs status` and `runs result` read a call that answered running
 * (src/runs/tasks.ts).
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, parse, resolve } from "node:path";
import { ConfirmationError } from "../approvals.ts";
import { gateOf, requireConfirmation } from "../confirm/index.ts";
import { inventory } from "../runs/inventory.ts";
import { removeRuns } from "../runs/remove.ts";
import { pruneRequest } from "./storage.ts";
import type { RunContext } from "./types.ts";
import { fetchRun, pushRun } from "../runs/archive.ts";
import { EMPTY_STORAGE, resolveRunStores } from "../storage.ts";
import { checkStoreEnvironment } from "./context.ts";
import { InputError } from "../errors.ts";
import { RUN_RECORD_FILE, REQUEST_FILE } from "../runs/dir.ts";
import { STATE_FILE, readRunState } from "../runs/execute.ts";
import type { RunState } from "../runs/execute.ts";
import { CALLS_DIR, journalCount } from "../runs/journal.ts";
import { licenseFields, LicenseError, requireGrant } from "../license.ts";
import { WriteJournal } from "../library/undo.ts";
import { readText } from "../library/write.ts";
import { readRun, type StagedCandidate } from "../loop.ts";
import { isPuppetRun, PUPPET_FILE, readPuppet } from "../puppet/store.ts";
import { recordSha256 } from "../provenance-binding.ts";
import type { Provenance } from "../types.ts";
import { routeName, roleOf, routeOverride } from "../routes.ts";
import { LOCK_FILE, runLockLive, waitForLock } from "../runs/lock.ts";
import { DEFAULT_RUNS } from "../runs/plan.ts";
import { runningOutcome, taskResult, taskStatus } from "../runs/tasks.ts";
import { costText, usd } from "./result.ts";
import { defineCommand, type JsonSchemaObject } from "./types.ts";

const RUN_ID = /^r-[0-9a-f]{16}$/;

/**
 * A journaled call's cost: its dollars, and for a metered call its credits with its dollars marked
 * an estimate from list prices when they are one.
 */
function journalCost(c: { costUsd: unknown; costSource: unknown; credits?: unknown }): string {
  if (c.costSource === "plan") return "covered by plan";
  if (typeof c.costUsd !== "number") return String(c.costUsd);
  const credits = c.credits;
  if (credits !== null && typeof credits !== "number") return String(c.costUsd);
  return costText(c.costUsd, {
    credits: credits ?? 0,
    costEstimated: c.costSource === "estimate",
    ...(credits === null && { creditsUncounted: 1 }),
  });
}

const RUNS_DIR_PROPERTY = {
  type: "string",
  description: "the runs directory",
  default: DEFAULT_RUNS,
} as const;

/** Where a run stands: its state, or `interrupted` when the process running it is gone. */
type Status = RunState["status"] | "interrupted" | "unknown";

/** One run as `runs list` shows it. */
export interface RunSummary {
  runId: string;
  runDir: string;
  command: string | null;
  digest: string | null;
  status: Status;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  attempts: number;
  /** How many calls the run's journal holds. */
  calls: number;
  forecastUsd: number | null;
  capUsd: number | null;
}

function readJsonFile(path: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function summary(runDir: string): RunSummary {
  const state = readRunState(runDir);
  const request = readJsonFile(join(runDir, REQUEST_FILE));
  const record = readJsonFile(join(runDir, RUN_RECORD_FILE));
  let status: Status = state?.status ?? "unknown";
  if (status === "running") {
    if (!runLockLive(runDir)) status = "interrupted";
  }
  const number = (v: unknown) => (typeof v === "number" ? v : null);
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    runId: basename(runDir),
    runDir,
    command: state?.command ?? text(record?.["command"]),
    digest: state?.digest ?? text(request?.["digest"]),
    status,
    startedAt: state?.startedAt ?? null,
    finishedAt: state?.finishedAt ?? null,
    exitCode: state?.exitCode ?? null,
    attempts: state?.attempts ?? 0,
    calls: journalCount(join(runDir, CALLS_DIR)),
    forecastUsd: number(request?.["forecastUsd"]),
    capUsd: number(request?.["capUsd"]),
  };
}

function listRuns(runsDir: string): RunSummary[] {
  let names: string[];
  try {
    names = readdirSync(runsDir);
  } catch {
    return [];
  }
  return names
    .filter((name) => RUN_ID.test(name))
    .sort()
    .map((name) => summary(join(runsDir, name)));
}

function line(r: RunSummary): string {
  const cost = r.forecastUsd === null ? "" : `  forecast ${usd(r.forecastUsd)}`;
  return `${r.runId}  ${r.command ?? "?"}  ${r.status}  ${r.calls} call(s)${cost}`;
}

function archiveOptions(ctx: RunContext) {
  checkStoreEnvironment(ctx);
  return {
    settings: ctx.settings.storage ?? EMPTY_STORAGE,
    stateDir: ctx.settings.stateDir,
    targetDir: resolve("."),
    env: ctx.env,
  };
}

interface RunsListArgs {
  remote?: boolean;
  runs?: string;
}

export const runsListCommand = defineCommand<RunsListArgs>({
  name: "runs list",
  tool: "runs_list",
  summary: "list the runs in the runs directory and where each stands",
  details: `Lists every run directory (r-<16 hex of the request digest>) under --runs: its command,
digest, status (running, finished, failed, or interrupted when the process running it is gone),
times, attempts and how many calls its journal holds. With --remote, lists archived runs instead,
including the latest snapshot time, bytes, candidate count, pick status and missing objects.
Spends nothing and writes nothing.`,
  input: {
    type: "object",
    properties: {
      runs: RUNS_DIR_PROPERTY,
      remote: { type: "boolean", description: "list the configured run archive" },
    },
    additionalProperties: false,
  },
  effect: { readOnly: true, spends: "never", writes: "none" },
  async run(args, ctx) {
    if (args.remote) {
      if (args.runs !== undefined) throw new InputError("--remote cannot be combined with --runs");
      const runs = (await inventory(archiveOptions(ctx))).runs.map((run) => run.summary);
      const human =
        runs
          .map(
            (r) =>
              `${r.runId} ${r.archivedAt} ${r.bytes} bytes, ${r.candidates} candidates, ${r.picked ? "picked" : "unpicked"}${r.incomplete ? ", incomplete" : ""}`,
          )
          .join("\n") || "no archived runs";
      return { exitCode: 0, fields: { runs }, human };
    }
    const runsDir = resolve(args.runs ?? DEFAULT_RUNS);
    const runs = listRuns(runsDir);
    const human = runs.length === 0 ? `no runs in ${runsDir}` : runs.map(line).join("\n");
    return { exitCode: 0, fields: { runsDir, runs }, human };
  },
});

// apply keeps the media extension in the sidecar name. request-change drops it and
// binds the sidecar independently of the candidate in run.json.
async function stagedCopies(runDir: string, { file, provenance }: StagedCandidate) {
  if (basename(file) !== file || !file)
    throw new InputError("expected a staged candidate filename");
  const copies = new Map<string, Provenance>();
  const digest = recordSha256(provenance);
  if (provenance.binding && provenance.binding.recordSha256 !== digest)
    throw new InputError(`changed provenance for ${file}`);
  for (const stem of new Set([file, parse(file).name])) {
    const path = join(runDir, `${stem}.provenance.json`);
    const text = await readText(path);
    if (text === undefined) continue;
    const copy: Provenance = JSON.parse(text);
    if (recordSha256(copy) !== digest || (copy.binding && copy.binding.recordSha256 !== digest))
      throw new InputError(`staged provenance differs from run.json at ${path}`);
    copies.set(path, copy);
  }
  return copies;
}

export const runsDeclareGrantCommand = defineCommand<{ run: string; route: string; by: string }>({
  name: "runs declare-grant",
  tool: null,
  summary: "record a missing output grant for one route in a staged run",
  details: `Use the route printed by pick and the name of the person declaring the grant.
Set outputGrant for that provider and model in developer settings first. This fills only
missing grants in run.json, staged provenance files or puppet.json. It leaves the call journal and staged media unchanged.`,
  input: {
    type: "object",
    properties: {
      run: { type: "string", description: "staged run directory", placeholder: "<directory>" },
      route: {
        type: "string",
        description: "recorded route",
        placeholder: "<provider:operation:model>",
      },
      by: { type: "string", description: "person declaring the grant", placeholder: "<name>" },
    },
    required: ["run", "route", "by"],
    additionalProperties: false,
  },
  positionals: [{ name: "run" }],
  effect: { readOnly: false, spends: "never", writes: "runs" },
  async run(args, ctx) {
    const by = args.by.trim();
    if (!by) throw new InputError("--by needs the name of the person declaring the grant");
    const runDir = resolve(args.run);
    const member =
      /^member-[1-9]\d*$/.test(basename(runDir)) &&
      isPuppetRun(runDir) &&
      !existsSync(join(runDir, RUN_RECORD_FILE));
    const recordDir = member ? dirname(runDir) : runDir;
    if (!existsSync(join(recordDir, RUN_RECORD_FILE)))
      throw new InputError(`no staged run in ${runDir}`);
    const lock = await waitForLock(join(runDir, LOCK_FILE));
    try {
      const run = await readRun(recordDir);
      const puppet = isPuppetRun(runDir) ? await readPuppet(runDir) : undefined;
      if (member && (!("command" in run) || run.command !== "puppet" || !puppet))
        throw new InputError("Expected a staged puppet member");
      if (!puppet && !Array.isArray(run.candidates))
        throw new InputError("expected a staged run with candidates");
      const at = new Date().toISOString();
      let updated = 0;
      const writes = new Map<string, unknown>();
      const records: { provenance: Provenance; candidate?: StagedCandidate }[] = puppet
        ? [{ provenance: puppet.provenance }]
        : run.candidates.map((candidate) => ({ provenance: candidate.provenance, candidate }));
      for (const { provenance, candidate } of records) {
        const missing = provenance.calls.filter(
          (c) => c.route === args.route && c.outputGrant === undefined,
        );
        if (!missing.length) continue;
        const copies = candidate
          ? await stagedCopies(runDir, candidate)
          : new Map<string, Provenance>();
        for (const call of missing) {
          const { operation, model } = call;
          const role = roleOf(operation, ctx.extensions?.operations);
          const { field, override } = routeOverride(ctx.settings, operation, role);
          if (
            override?.outputGrant === undefined ||
            override.model !== model ||
            routeName(override.provider, operation, model) !== call.route
          )
            throw new LicenseError(
              `set ${field ?? `routes.${operation}`}.outputGrant for the recorded route ${call.route} in developer settings`,
            );
          const source = `${field}.outputGrant`;
          call.outputGrant = requireGrant(override.outputGrant, source);
          call.outputGrantDeclaration = { afterCall: true, by, at, source };
          updated++;
        }
        const fields = licenseFields(puppet?.profile ?? run.profile, provenance.calls);
        for (const record of [provenance, ...copies.values()]) {
          Object.assign(record, fields, { calls: provenance.calls });
          if (record.binding) record.binding.recordSha256 = recordSha256(record);
        }
        for (const [path, copy] of copies) writes.set(path, copy);
      }
      if (!updated)
        throw new InputError(`no missing output grant for route ${args.route} in run ${run.runId}`);
      // Commit the authoritative record last. Each journal write replaces one file atomically.
      writes.set(join(runDir, puppet ? PUPPET_FILE : RUN_RECORD_FILE), puppet ?? run);
      const journal = new WriteJournal("replace");
      try {
        for (const [path, record] of writes)
          await journal.write(path, `${JSON.stringify(record, null, 2)}\n`);
      } catch (error) {
        const failed = await journal.restore();
        if (failed.length)
          throw new Error(`could not restore ${failed.join(", ")}`, { cause: error });
        throw error;
      }
      return {
        exitCode: 0,
        fields: { runId: run.runId, route: args.route, by, at, updated },
        human: `Declared the output grant for ${args.route} in ${run.runId} (${updated} call records). Retry pick on this run.`,
      };
    } finally {
      lock.release();
    }
  },
});

export const runsRemoveCommand = defineCommand<{ run?: string; before?: string; apply?: string }>({
  name: "runs remove",
  tool: "runs_remove",
  summary: "report archived runs and exclusive media or apply a confirmed removal report",
  details: `Supply one run ID or --before with a zoned ISO timestamp to report all matching snapshots
and their exclusive media without deleting anything. --apply <report> requires a person's
confirmation (exit 8). Without versioning deletion is permanent. Pause uploads while applying.`,
  input: {
    type: "object",
    properties: {
      run: { type: "string", placeholder: "[<run>]", description: "archived run ID" },
      before: {
        type: "string",
        placeholder: "<time>",
        description: "select runs last archived before this time",
      },
      apply: {
        type: "string",
        placeholder: "<report>",
        description: "apply a saved removal report",
      },
    },
    additionalProperties: false,
  },
  positionals: [{ name: "run" }],
  effect: { readOnly: false, spends: "never", writes: "state" },
  async run(args, ctx) {
    const fields = await removeRuns({
      ...archiveOptions(ctx),
      ...args,
      async confirm(summary, body) {
        try {
          await requireConfirmation(pruneRequest(body, summary), gateOf(ctx), {
            person: true,
            undelegated: true,
          });
        } catch (error) {
          if (error instanceof ConfirmationError && error.code === "github_approval_pending")
            throw new ConfirmationError("confirmation_required", error.message, error.confirmation);
          throw error;
        }
      },
    });
    const lines =
      "records" in fields
        ? [
            `report ${fields.report} for ${fields.store}, versioning ${fields.versioning}, ${fields.bytes} bytes`,
            ...fields.records.map((r) => `record ${r.runId} ${r.hash} ${r.size} bytes`),
            ...fields.media.map((m) => `media ${m.hash} ${m.size} bytes`),
          ]
        : [
            `removed ${fields.removed.length} objects from ${fields.store}`,
            ...fields.skipped.map((s) => `skipped ${s.hash}: ${s.reason}`),
            ...fields.denied.map((d) => `${d.code} ${d.hash}`),
          ];
    return { exitCode: 0, fields, human: lines.join("\n") };
  },
});

interface RunArgs {
  run: string;
  runs?: string;
}

const runInput: JsonSchemaObject = {
  type: "object",
  properties: {
    run: { type: "string", description: "the run id", placeholder: "<r-16hex>" },
    runs: RUNS_DIR_PROPERTY,
  },
  required: ["run"],
  additionalProperties: false,
};

function archiveCommand(operation: "push" | "fetch") {
  const push = operation === "push";
  return defineCommand<RunArgs & { snapshot?: string }>({
    name: `runs ${operation}`,
    tool: `runs_${operation}`,
    summary: push
      ? "archive one run including prompts and unpicked media"
      : "restore an archived run to a new run directory",
    details: push
      ? "Uploads the run under --runs to the separate storage.runs store. This includes prompts, journal entries and rejected candidates. Verifies existing media and returns the snapshot digest."
      : "Restores the run from storage.runs under --runs. Requires read access and, without --snapshot, list access. Refuses an existing run directory.",
    input: push
      ? runInput
      : {
          ...runInput,
          properties: {
            ...runInput.properties,
            snapshot: {
              type: "string",
              description: "snapshot digest from runs push, required when several versions exist",
              placeholder: "<digest>",
            },
          },
        },
    positionals: [{ name: "run" }],
    effect: { readOnly: false, spends: "never", writes: push ? "state" : "runs" },
    async run(args, ctx) {
      checkStoreEnvironment(ctx);
      const stores = resolveRunStores(
        ctx.settings.storage ?? EMPTY_STORAGE,
        ctx.settings.stateDir,
        resolve("."),
        args.run,
        ctx.env,
      );
      const runDir = join(resolve(args.runs ?? DEFAULT_RUNS), args.run);
      if (push) {
        const fields = await pushRun(runDir, stores);
        return { exitCode: 0, fields, human: `archived ${args.run} snapshot ${fields.snapshot}` };
      }
      const fields = await fetchRun(runDir, stores, args.snapshot);
      return { exitCode: 0, fields, human: `restored ${runDir}` };
    },
  });
}

export const runsPushCommand = archiveCommand("push");
export const runsFetchCommand = archiveCommand("fetch");

export const runsShowCommand = defineCommand<RunArgs>({
  name: "runs show",
  tool: "runs_show",
  summary: "show one run: its request, state, record and journaled calls",
  details: `Shows the run named by its id (r-<16 hex>) under --runs: the request (request.json, the
WorkPlan), the state (state.json), the run record (run.json) and each call in its journal
(calls/<callKey>.json) with its operation, provider, model and cost. Spends nothing and writes
nothing.`,
  input: runInput,
  positionals: [{ name: "run" }],
  effect: { readOnly: true, spends: "never", writes: "none" },
  async run(args) {
    if (!RUN_ID.test(args.run))
      throw new InputError(`invalid run id "${args.run}": expected r-<16 hex>`);
    const runDir = join(resolve(args.runs ?? DEFAULT_RUNS), args.run);
    if (!existsSync(runDir)) throw new InputError(`no run ${args.run} in ${dirname(runDir)}`);
    const callsDir = join(runDir, CALLS_DIR);
    let names: string[];
    try {
      names = readdirSync(callsDir).filter((n) => /^[0-9a-f]{64}\.json$/.test(n));
    } catch {
      names = [];
    }
    const calls = names.sort().flatMap((name) => {
      const entry = readJsonFile(join(callsDir, name));
      if (entry === undefined) return [];
      const record = entry["record"] as Record<string, unknown> | undefined;
      return [
        {
          callKey: entry["callKey"],
          operation: entry["operation"],
          provider: entry["provider"],
          model: entry["model"],
          costUsd: record?.["costUsd"] ?? null,
          costSource: record?.["costSource"] ?? null,
          ...(record !== undefined && "credits" in record && { credits: record["credits"] }),
          requestId: record?.["requestId"] ?? null,
        },
      ];
    });
    const fields = {
      ...summary(runDir),
      request: readJsonFile(join(runDir, REQUEST_FILE)) ?? null,
      state: readJsonFile(join(runDir, STATE_FILE)) ?? null,
      record: readJsonFile(join(runDir, RUN_RECORD_FILE)) ?? null,
      journal: calls,
    };
    const human = [
      line(fields),
      ...calls.map(
        (c) =>
          `  ${String(c.operation)}  ${String(c.provider)}  ${String(c.model)}  ${journalCost(c)}`,
      ),
    ].join("\n");
    return { exitCode: 0, fields, human };
  },
});

const TASK_ID_PROPERTY = {
  id: {
    type: "string",
    description: "the taskId a running answer named",
    placeholder: "<t-16hex>",
  },
} as const;

interface TaskArgs {
  id: string;
}

export const runsStatusCommand = defineCommand<TaskArgs>({
  name: "runs status",
  serverThread: true,
  tool: "runs_status",
  summary: "say where a call that answered running stands: working, completed or failed",
  details: `Reads the call a running answer (running: true) named by its taskId: its status
(working, completed or failed), its tool and the runs it started. Spends nothing and writes
nothing.`,
  input: {
    type: "object",
    properties: TASK_ID_PROPERTY,
    required: ["id"],
    additionalProperties: false,
  },
  positionals: [{ name: "id" }],
  effect: { readOnly: true, spends: "never", writes: "none" },
  async run(args, ctx) {
    const { outcome: _, ...task } = taskStatus(ctx.settings.stateDir, args.id);
    return { exitCode: 0, fields: task, human: `${task.taskId}  ${task.tool}  ${task.status}` };
  },
});

export const runsResultCommand = defineCommand<TaskArgs>({
  name: "runs result",
  serverThread: true,
  tool: "runs_result",
  summary: "return what a call that answered running returned once it ended",
  details: `Returns exactly the result document the call named by the taskId returned when it
ended, its exit code included. While that call is still going in this server it waits up to
40 s, then answers running: true again. It runs nothing again, so it never pays. Spends nothing
and writes nothing.`,
  input: {
    type: "object",
    properties: TASK_ID_PROPERTY,
    required: ["id"],
    additionalProperties: false,
  },
  positionals: [{ name: "id" }],
  effect: { readOnly: true, spends: "never", writes: "none" },
  async run(args, ctx) {
    const task = await taskResult(ctx.settings.stateDir, args.id);
    if (!task.outcome) return runningOutcome(task);
    const { notKept } = task;
    return notKept
      ? { ...task.outcome, fields: { ...task.outcome.fields, notKept } }
      : task.outcome;
  },
});
