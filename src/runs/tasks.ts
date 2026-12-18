/**
 * Calls that answered before they ended (#1184). A call still going after ANSWER_WITHIN_MS
 * answers with one id of its own (`t-<16 hex>`, never a run's id: the same request under another
 * runs directory has the same run id); `runs status` says where it stands and `runs result` returns exactly what
 * the finished call returned, the shape of the MCP tasks extension's taskId, tasks/get and
 * tasks/result. Collecting reads what the call kept and never runs the command again, so it never
 * pays. The outcome is kept in this process and, unless the server is read-only, under
 * `<stateDir>/tasks/<taskId>.json`, so a restarted server or the CLI reads it too.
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

/**
 * How long `runs result` waits on a call still going. Five seconds short of ANSWER_WITHIN_MS, so
 * the collect call answers inside its own deadline.
 */
export const COLLECT_WAIT_MS = ANSWER_WITHIN_MS - 5_000;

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
  /** Set when the outcome could not be written under the state directory. */
  notKept?: NotKept;
}

export interface NotKept {
  path: string;
  message: string;
}

interface Live {
  taskId: string;
  tool: string;
  runs: StartedRun[];
  settled: Promise<Outcome>;
  outcome?: Outcome;
  notKept?: NotKept;
}

const live = new Map<string, Live>();
const TASK_ID = /^t-[0-9a-f]{16}$/;

/** A new call's id, `t-<16 hex>`: a running answer's, and the MCP task's when it runs as one. */
export function newTaskId(): string {
  return `t-${randomBytes(8).toString("hex")}`;
}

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
  const { taskId, tool, runs, outcome, notKept } = task;
  if (outcome === undefined) return { taskId, tool, status: "working", runs };
  const status = outcome.exitCode === 0 ? "completed" : "failed";
  return { taskId, tool, status, runs, outcome, ...(notKept && { notKept }) };
}

/**
 * Registers a call that answers before it ends and returns its new id. `runs` is the call's own
 * list, which grows as it starts runs. `stateDir` is read once the call ends: the state directory
 * of the settings that call read. `persist: false` (a read-only server) keeps the outcome in this
 * process only.
 */
export function startTask(
  stateDir: () => string,
  tool: string,
  runs: StartedRun[],
  settled: Promise<Outcome>,
  persist = true,
  taskId = newTaskId(),
): string {
  const task: Live = { taskId, tool, runs, settled };
  live.set(taskId, task);
  void settled.then((outcome) => {
    task.outcome = outcome;
    if (!persist) return;
    const dir = join(stateDir(), "tasks");
    const path = join(dir, `${taskId}.json`);
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path, JSON.stringify(recordOf(task)));
      live.delete(taskId);
    } catch (error) {
      task.notKept = { path, message: error instanceof Error ? error.message : String(error) };
    }
  });
  return taskId;
}

function stored(stateDir: string, id: string): TaskRecord {
  if (!TASK_ID.test(id)) throw new InputError(`invalid task id "${id}": expected t-<16 hex>`);
  const path = join(stateDir, "tasks", `${id}.json`);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new InputError(
        `no call answered running under ${id}; runs_show shows the run, and repeating its request resumes it`,
      );
    }
    throw new InputError(`the task record ${path} is unreadable: ${(error as Error).message}`);
  }
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch (error) {
    throw new InputError(`the task record ${path} is corrupt: ${(error as Error).message}`);
  }
  const fault = faultOf(record, id);
  if (fault) throw new InputError(`the task record ${path} is corrupt: ${fault}`);
  return record as TaskRecord;
}

/**
 * What makes a kept record unusable, else undefined. A record is written only once its call
 * ended, so it holds that call's id, tool and runs, a finished status and the outcome it names.
 */
function faultOf(record: unknown, id: string): string | undefined {
  if (typeof record !== "object" || record === null || Array.isArray(record))
    return "not a JSON object";
  const r = record as Record<string, unknown>;
  if (r["taskId"] !== id) return `its taskId is ${JSON.stringify(r["taskId"])}, not "${id}"`;
  if (typeof r["tool"] !== "string") return "it names no tool";
  const runs = r["runs"];
  if (
    !Array.isArray(runs) ||
    !runs.every(
      (run) =>
        typeof run === "object" &&
        run !== null &&
        typeof (run as Record<string, unknown>)["runId"] === "string" &&
        typeof (run as Record<string, unknown>)["runDir"] === "string",
    )
  )
    return "its runs are not a list of { runId, runDir }";
  const outcome = r["outcome"] as Record<string, unknown> | undefined;
  if (typeof outcome !== "object" || outcome === null || Array.isArray(outcome))
    return "it keeps no outcome";
  if (typeof outcome["exitCode"] !== "number") return "its outcome has no exit code";
  if (typeof outcome["fields"] !== "object" || outcome["fields"] === null)
    return "its outcome has no fields";
  if (typeof outcome["human"] !== "string") return "its outcome has no human summary";
  const status = outcome["exitCode"] === 0 ? "completed" : "failed";
  if (r["status"] !== status)
    return `its status is ${JSON.stringify(r["status"])}, but its outcome's exit code makes it ${status}`;
  return undefined;
}

/** Where the call named by a task id stands. */
export function taskStatus(stateDir: string, id: string): TaskRecord {
  const task = live.get(id);
  return task ? recordOf(task) : stored(stateDir, id);
}

/**
 * The finished call's record, waiting up to COLLECT_WAIT_MS while it is still going in this
 * process; a record whose status is still `working` came back before it ended.
 */
export async function taskResult(stateDir: string, id: string): Promise<TaskRecord> {
  const task = live.get(id);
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
