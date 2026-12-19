import { SHARE_ENV, Worker } from "node:worker_threads";
import { lockToken } from "./runs/lock.ts";
import type { Outcome, RunContext } from "./commands/types.ts";
import type { ChannelFields, ConfirmRequest } from "./confirm/prompt.ts";
import type { FormAnswer, SealedRequest } from "./confirm/mcp.ts";

/** What a work thread needs to run one tool call (src/mcp-worker.ts). */
export interface WorkRequest {
  /** The command's `name`, looked up again in the work thread's own registry. */
  command: string;
  args: Record<string, unknown>;
  context: {
    env?: NodeJS.ProcessEnv;
    providerScript?: string;
    workItem?: string;
    tolerantPacks?: boolean;
  };
  /** The options of the call's form port, when a form may be asked. */
  port?: {
    sealed?: SealedRequest;
    answer?: FormAnswer;
    fields: ChannelFields;
  };
  client?: string;
  /**
   * The call can be aborted: the thread gives its command a signal. Its one Int32 is set to 1 the
   * moment the call is aborted, so the command sees the abort even before the thread reads the
   * abort message (a command that held the CPU resumes with queued continuations first).
   */
  cancelled?: SharedArrayBuffer;
}

export interface WorkResult {
  outcome: Outcome;
  asked?: ConfirmRequest;
  /** The call's context could not be built; `outcome` is that error. */
  contextFailed?: true;
}

export interface WorkHooks {
  log: (message: string) => void;
  progress?: RunContext["progress"];
  runStarted?: RunContext["runStarted"];
  called?: (stateDir: string) => void;
  signal?: AbortSignal;
}

/** A message from the work thread about the call `id`. */
export type WorkMessage =
  | { id: number; log: string }
  | { id: number; called: string }
  | { id: number; progress: Parameters<NonNullable<RunContext["progress"]>>[0] }
  | { id: number; runStarted: Parameters<NonNullable<RunContext["runStarted"]>>[0] }
  | ({ id: number } & WorkResult);

interface Pending {
  hooks: WorkHooks;
  resolve: (result: WorkResult) => void;
  reject: (error: unknown) => void;
}

// One thread serves every server in the process; it is made at the first call. Each thread has
// its own pending calls, so a dead thread's end never touches calls sent to its replacement.
let worker: { thread: Worker; pending: Map<number, Pending> } | undefined;
let nextId = 0;

function start(): NonNullable<typeof worker> {
  const thread = new Worker(
    new URL(
      import.meta.url.endsWith(".ts") ? "./mcp-worker.ts" : "./mcp-worker.js",
      import.meta.url,
    ),
    // Changes to process.env (tests, settings) reach the thread; its run locks are this process's.
    { env: SHARE_ENV, workerData: { lockToken } },
  );
  const made = { thread, pending: new Map<number, Pending>() };
  const { pending } = made;
  const end = (error: unknown) => {
    if (worker === made) worker = undefined;
    for (const [id, call] of [...pending]) {
      pending.delete(id);
      call.reject(error);
    }
  };
  thread.on("message", (message: WorkMessage) => {
    const call = pending.get(message.id);
    if (call === undefined) return;
    if ("log" in message) call.hooks.log(message.log);
    else if ("called" in message) call.hooks.called?.(message.called);
    else if ("progress" in message) call.hooks.progress?.(message.progress);
    else if ("runStarted" in message) call.hooks.runStarted?.(message.runStarted);
    else {
      pending.delete(message.id);
      settle(made);
      const { id: _id, ...result } = message;
      call.resolve(result);
    }
  });
  thread.on("error", end);
  thread.on("exit", (code) => end(new Error(`the work thread exited with code ${code}`)));
  return made;
}

/** An idle thread must not keep the process alive. */
function settle({ thread, pending }: NonNullable<typeof worker>): void {
  if (pending.size === 0) thread.unref();
}

/** Runs one tool call's command on the work thread, so the server's thread stays free. */
export function runOnWorkThread(request: WorkRequest, hooks: WorkHooks): Promise<WorkResult> {
  const made = (worker ??= start());
  const { thread, pending } = made;
  const id = nextId++;
  const cancelled = hooks.signal && new SharedArrayBuffer(4);
  return new Promise<WorkResult>((resolve, reject) => {
    const onAbort = () => {
      Atomics.store(new Int32Array(cancelled!), 0, 1);
      thread.postMessage({ id, abort: true });
    };
    const finish = () => hooks.signal?.removeEventListener("abort", onAbort);
    pending.set(id, {
      hooks,
      resolve: (result) => (finish(), resolve(result)),
      reject: (error) => (finish(), reject(error)),
    });
    thread.ref();
    thread.postMessage({ id, request: { ...request, ...(cancelled && { cancelled }) } });
    if (hooks.signal?.aborted) onAbort();
    else hooks.signal?.addEventListener("abort", onAbort, { once: true });
  });
}
