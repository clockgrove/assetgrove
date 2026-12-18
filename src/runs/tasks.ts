/**
 * Calls that answered before they ended (#1184). A call still going after ANSWER_WITHIN_MS
 * answers with one id; `runs status` says where it stands and `runs result` returns exactly what
 * the finished call returned, the shape of the MCP tasks extension's taskId, tasks/get and
 * tasks/result. Collecting reads what the call kept and never runs the command again, so it never
 * pays. The outcome is kept in this process and under `<stateDir>/tasks/`, so a restarted server
 * or the CLI reads it too.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { InputError } from "../errors.ts";
import type { Outcome } from "../commands/types.ts";

/**
 * How long a call may run before the server answers that it is still going. Under the 60 s wait a
 * request had in a Claude cloud session (#1184), with margin; that client sends no progressToken.
 */
export const ANSWER_WITHIN_MS = 45_000;

/** How long `runs result` waits on a call still going, inside its own request's ANSWER_WITHIN_MS. */
export const COLLECT_WAIT_MS = 40_000;

export type TaskStatus = "working" | "completed" | "failed";

export interface StartedRun {
  runId: string;
  runDir: string;
}

/** What `runs status` reads; `outcome` is the finished call's, with the command that answered. */
export interface TaskRecord {
  taskId: string;
  tool: string;
  status: TaskStatus;
  runs: StartedRun[];
  outcome?: Outcome;
}

interface Live {
  taskId: string;
  tool: string;
  runs: StartedRun[];
  settled: Promise<Outcome>;
  outcome?: Outcome;
}

const live = new Map<string, Live>();
const TASK_ID = /^[rt]-[0-9a-f]{16}$/;

/** Resolves with the promise's value, or `undefined` once `ms` pass first. */
export async function within<T>(
  promise: Promise<T>,
  ms: number,
): Promise<{ value: T } | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((done) => {
    timer = setTimeout(() => done(undefined), ms);
  });
  try {
    return await Promise.race([promise.then((value) => ({ value })), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A deadline whose clock stops while `pause` holds it: `late` resolves once `ms` of unpaused time
 * pass. The MCP server pauses it while a form waits on a person, which keeps its own wait.
 */
export function pausableDeadline(ms: number) {
  let remaining = ms;
  let since = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fire!: () => void;
  const late = new Promise<undefined>((done) => {
    fire = () => done(undefined);
  });
  const arm = () => {
    since = Date.now();
    timer = setTimeout(fire, remaining);
  };
  arm();
  return {
    late,
    pause: () => {
      clearTimeout(timer);
      remaining = Math.max(0, remaining - (Date.now() - since));
    },
    resume: arm,
    stop: () => clearTimeout(timer),
  };
}

function recordOf(task: Live): TaskRecord {
  const { taskId, tool, runs, outcome } = task;
  if (outcome === undefined) return { taskId, tool, status: "working", runs };
  return { taskId, tool, status: outcome.exitCode === 0 ? "completed" : "failed", runs, outcome };
}

/**
 * Registers a call that answers before it ends and returns its id: its first run's id, else a new
 * one. `runs` is the call's own list, which grows as it starts runs; each run's id finds the task.
 */
export function startTask(
  stateDir: string,
  tool: string,
  runs: StartedRun[],
  settled: Promise<Outcome>,
): string {
  const taskId = runs[0]?.runId ?? `t-${randomBytes(8).toString("hex")}`;
  const task: Live = { taskId, tool, runs, settled };
  live.set(taskId, task);
  void settled.then((outcome) => {
    task.outcome = outcome;
    const dir = join(stateDir, "tasks");
    const text = JSON.stringify(recordOf(task));
    try {
      mkdirSync(dir, { recursive: true });
      for (const id of new Set([taskId, ...runs.map((r) => r.runId)]))
        writeFileSync(join(dir, `${id}.json`), text);
    } catch {
      // This process still answers from memory; only a restarted server loses the outcome.
    }
  });
  return taskId;
}

function find(id: string): Live | undefined {
  return live.get(id) ?? [...live.values()].find((t) => t.runs.some((r) => r.runId === id));
}

function stored(stateDir: string, id: string): TaskRecord {
  if (!TASK_ID.test(id)) throw new InputError(`invalid task id "${id}": expected r- or t-<16 hex>`);
  try {
    return JSON.parse(readFileSync(join(stateDir, "tasks", `${id}.json`), "utf8")) as TaskRecord;
  } catch {
    throw new InputError(
      `no call answered running under ${id}; runs_show shows the run, and repeating its request resumes it`,
    );
  }
}

/** Where the call named by a task or run id stands. */
export function taskStatus(stateDir: string, id: string): TaskRecord {
  const task = find(id);
  return task ? recordOf(task) : stored(stateDir, id);
}

/**
 * The finished call's record, waiting up to COLLECT_WAIT_MS while it is still going in this
 * process; a record whose status is still `working` came back before it ended.
 */
export async function taskResult(stateDir: string, id: string): Promise<TaskRecord> {
  const task = find(id);
  if (!task) return stored(stateDir, id);
  await within(task.settled, COLLECT_WAIT_MS);
  return recordOf(task);
}

/** The answer for a call still going: its id, its runs, and the call that collects its result. */
export function runningOutcome(task: TaskRecord): Outcome {
  const first = task.runs[0];
  return {
    exitCode: 0,
    fields: {
      running: true,
      taskId: task.taskId,
      status: task.status,
      ...(first && { runId: first.runId }),
      runs: task.runs,
      collect: { tool: "runs_result", arguments: { id: task.taskId } },
    },
    human: `${task.tool} is still going as ${task.taskId}; call runs_result with id ${task.taskId} to collect it`,
  };
}
