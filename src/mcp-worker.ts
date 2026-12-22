import { parentPort } from "node:worker_threads";
import { createRunContext, settingsScope } from "./commands/context.ts";
import { commands } from "./commands/registry.ts";
import { errorOutcome, runCommand } from "./commands/runner.ts";
import { elicitationPort } from "./confirm/mcp.ts";
import type { WorkRequest } from "./mcp-work.ts";

// The work thread of src/mcp-work.ts: it runs each tool call's command for the server's thread.

const port = parentPort!;
const aborts = new Map<number, AbortController>();

/** Posts `message`; a value that cannot be cloned goes as its JSON form. */
function post(message: { id: number } & Record<string, unknown>): void {
  try {
    port.postMessage(message);
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "DataCloneError") throw error;
    port.postMessage(JSON.parse(JSON.stringify(message)));
  }
}

/**
 * A controller whose signal reads the server's flag `cancelled` whenever its `aborted` is read, so
 * a check made before the thread reads the abort message (the paid-call check after a command held
 * the CPU) still sees the cancellation, and aborts the signal then.
 */
function cancellable(cancelled: SharedArrayBuffer): AbortController {
  const control = new AbortController();
  const flag = new Int32Array(cancelled);
  const own = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "aborted")!.get!;
  Object.defineProperty(control.signal, "aborted", {
    get(this: AbortSignal) {
      if (!own.call(this) && Atomics.load(flag, 0) === 1) control.abort();
      return own.call(this);
    },
  });
  return control;
}

async function run(id: number, request: WorkRequest): Promise<void> {
  const send = (message: Record<string, unknown>) => post({ id, ...message });
  const spec = commands.find((c) => c.name === request.command);
  if (spec === undefined) throw new Error(`unknown command ${request.command}`);
  const { context, args } = request;
  let ctx;
  try {
    ctx = await createRunContext({
      log: (message) => send({ log: message }),
      ...(context.tolerantPacks && { tolerantPacks: true }),
      ...(context.env && { env: context.env }),
      ...(context.providerScript !== undefined && { providerScript: context.providerScript }),
      ...(context.workItem !== undefined && { workItem: context.workItem }),
      ...settingsScope(args, spec.name),
    });
  } catch (error) {
    send({ outcome: errorOutcome(error), contextFailed: true });
    return;
  }
  send({ called: ctx.settings.stateDir });
  delete ctx.prompt;
  const prompt = request.port && elicitationPort(request.port);
  if (prompt) ctx.prompt = prompt;
  if (request.client !== undefined) ctx.client = request.client;
  ctx.via = "mcp";
  ctx.progress = (progress) => send({ progress });
  ctx.runStarted = (runStarted) => send({ runStarted });
  const control = aborts.get(id);
  if (control) ctx.signal = control.signal;
  const outcome = await runCommand(spec, args, ctx);
  send({ outcome, asked: prompt?.asked() });
}

port.on("message", (message: { id: number; request?: WorkRequest; abort?: true }) => {
  const { id, request } = message;
  if (message.abort) {
    aborts.get(id)?.abort();
    return;
  }
  if (request === undefined) return;
  if (request.cancelled) aborts.set(id, cancellable(request.cancelled));
  run(id, request)
    .catch((error) => post({ id, outcome: errorOutcome(error) }))
    .finally(() => aborts.delete(id));
});
