import {
  McpServer,
  SdkError,
  SdkErrorCode,
  createRequestStateCodec,
  fromJsonSchema,
  inputRequired,
  inputResponse,
  isInputRequiredResult,
} from "@modelcontextprotocol/server";
import {
  InMemoryTaskStore,
  TasksExtension,
  declaresTasksExtension,
} from "@modelcontextprotocol/server/ext/tasks";
import type { TaskHandle } from "@modelcontextprotocol/server/ext/tasks";
import type {
  CallToolResult,
  ElicitRequestFormParams,
  RequestStateCodec,
  ServerContext,
  ToolAnnotations,
} from "@modelcontextprotocol/server";
import { randomBytes } from "node:crypto";
import { StdioServerTransport, serveStdio } from "@modelcontextprotocol/server/stdio";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { Readable, Writable } from "node:stream";
import { join, resolve } from "node:path";
import { describeBible } from "./bible.ts";
import { createRunContext, canSpend, isPaid, settingsScope } from "./commands/context.ts";
import { commands } from "./commands/registry.ts";
import { refusal, resultDocument } from "./commands/result.ts";
import { availableCommands, errorOutcome, runCommand, toolInputSchema } from "./commands/runner.ts";
import type { CommandSpec, Outcome, RunContext } from "./commands/types.ts";
import {
  clientOf,
  confirmForm,
  elicitationPort,
  FORM_OUTCOMES,
  formOutcome,
} from "./confirm/mcp.ts";
import type { FormAnswer, SealedRequest } from "./confirm/mcp.ts";
import { runOnWorkThread } from "./mcp-work.ts";
import type { ConfirmRequest } from "./confirm/prompt.ts";
import { formLines } from "./confirm/prompt.ts";
import { digestOf } from "./confirm/records.ts";
import { InputError, ProviderError } from "./errors.ts";
import { checkTrackedKeys } from "./guard.ts";
import { redact } from "./redact.ts";
import type { GenerationProvider } from "./gateway/provider.ts";
import { PlanChangedError, applyPlan, createPlan, savePlan } from "./planning.ts";
import type { SpendLedger } from "./spend.ts";
import { projectDir } from "./tree/project.ts";
import {
  ANSWER_WITHIN_MS,
  newTaskId,
  pausableDeadline,
  runningOutcome,
  startTask,
  within,
} from "./runs/tasks.ts";
import type { StartedRun } from "./runs/tasks.ts";
import { runFind } from "./commands/search.ts";
import { TreeServer } from "./tree/serve.ts";
import type { SearchRunner } from "./tree/serve.ts";
import type { KindTraits } from "./frames.ts";

export interface ToolContext {
  provider?: GenerationProvider;
  providerName?: string;
  /** The cross-run spend ledger every paid call also reserves against (src/spend.ts). */
  ledger?: SpendLedger;
  /** Receives one line per provider decision call during apply. */
  log?: (message: string) => void;
  /** The developer settings' run cap (`caps.runUsd`), which bounds plan and apply. */
  runCapUsd?: number;
  /** The developer settings' prompt-policy allow terms (`promptPolicy.allow`). */
  promptAllow?: readonly string[];
  /** The plan command's request digest, recorded in the saved plan. */
  requestDigest?: string;
  /** The loaded kinds' `frames` traits (the settings' extensions); core's own kinds when absent. */
  kinds?: KindTraits;
}

type Arguments = Record<string, unknown>;

function stringArg(args: Arguments, key: string, required = true): string | undefined {
  const value = args[key];
  if (value === undefined && !required) return undefined;
  if (typeof value !== "string" || value.trim() === "")
    throw new InputError(`missing or invalid ${key}`);
  return value;
}

/** CLI and MCP share the same file loading and generation entry points. */
export function generationTool(
  name: "apply",
  args: Arguments,
  context?: ToolContext,
): ReturnType<typeof applyPlan>;
export function generationTool(
  name: string,
  args: Arguments,
  context?: ToolContext,
): Promise<Record<string, unknown>>;
export async function generationTool(
  name: string,
  args: Arguments,
  context: ToolContext = {},
): Promise<Record<string, unknown>> {
  if (name === "bible_describe") return describeBible(stringArg(args, "bible")!);
  if (name === "plan") {
    const optional = (key: string) => stringArg(args, key, false);
    const created = await createPlan({
      biblePath: stringArg(args, "bible")!,
      specPath: stringArg(args, "spec")!,
      profilePath: stringArg(args, "profile")!,
      ...(optional("brief") && { briefPath: optional("brief")! }),
      ...(optional("runOptions") && { runOptionsPath: optional("runOptions")! }),
      ...(optional("template") && { templatePath: optional("template")! }),
      ...(optional("identityMode") && { identityMode: optional("identityMode")! }),
      ...context,
    });
    const planPath = resolve(stringArg(args, "out")!);
    await savePlan(created.plan, planPath);
    return { planPath, ...created };
  }
  if (name === "apply") {
    if (!context.provider) throw new ProviderError("apply requires a generation provider");
    const result = await applyPlan(stringArg(args, "plan")!, {
      provider: context.provider,
      providerName: context.providerName,
      ...(context.ledger && { ledger: context.ledger }),
      ...(context.log && { log: context.log }),
      ...(context.runCapUsd !== undefined && { runCapUsd: context.runCapUsd }),
      ...(context.promptAllow && { promptAllow: context.promptAllow }),
      ...(context.kinds && { kinds: context.kinds }),
      ...(stringArg(args, "out", false) && { outDir: args["out"] as string }),
    });
    return result;
  }
  throw new InputError(`unknown generation tool ${name}`);
}

/** The one output schema of every tool: the result document, open to each command's fields. */
const outputSchema = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    exitCode: { type: "integer" },
    command: { type: ["string", "null"] },
    /** How the call's confirmation form ended (src/confirm/mcp.ts); absent when it asked no one. */
    form: { type: "string", enum: [...FORM_OUTCOMES] },
    /** The lines of the answered form that did not fit its phone budget, in full (formLines). */
    formUnshown: { type: "array", items: { type: "string" } },
    error: {
      type: "object",
      properties: { code: { type: "string" }, message: { type: "string" } },
      required: ["code", "message"],
    },
  },
  required: ["ok", "exitCode", "command"],
};

/** The confirmation kinds headless settings answer without a person. */
const HEADLESS_ANSWERS: ReadonlySet<string> = new Set(["spend", "pick", "write"]);

/**
 * The confirmation a tool asks for under these settings: its command's `confirm`, or spend for a
 * command that spends only under some settings (find and search index with a hosted embedder).
 * Find is marked under every embedder: its `--outliers` asks style-outlier decisions under each.
 */
function toolConfirm(spec: CommandSpec, ctx?: RunContext): string | undefined {
  if (spec.confirm !== undefined) return spec.confirm;
  if (ctx !== undefined && spec.spendsWith !== undefined && canSpend(spec, ctx)) return "spend";
  return undefined;
}

/**
 * Whether a tool is marked as requiring the person (`anthropic/requiresUserInteraction`): every
 * tool with a confirmation under the server's settings, except spend, pick and write tools when
 * the settings are headless, and the spend tools and the pick and pick_batch tools whose scope the
 * settings' `delegation` names (approve, library adopt and card accept stay marked). A tool whose
 * every call is `personOnly` stays marked under headless settings: its edits need a person.
 */
export function requiresUserInteraction(
  spec: CommandSpec,
  headless: boolean,
  ctx?: RunContext,
): boolean {
  const confirm = toolConfirm(spec, ctx);
  if (confirm === undefined) return false;
  if (headless && HEADLESS_ANSWERS.has(confirm) && spec.personOnly !== true) return false;
  const scopes = ctx?.settings.delegation?.scopes ?? [];
  if (confirm === "spend" && scopes.includes("spend")) return false;
  const picks = spec.tool === "pick" || spec.tool === "pick_batch";
  return !(confirm === "pick" && picks && scopes.includes("pick"));
}

/**
 * A tool's annotations, from its command's effect (design section 5) and, for a command that
 * spends only under some settings (find and search index with a hosted embedder), these settings.
 */
export function toolAnnotations(
  spec: CommandSpec,
  ctx?: RunContext,
  readOnlyServer = false,
): ToolAnnotations {
  const paid = ctx === undefined ? isPaid(spec) : canSpend(spec, ctx);
  return {
    // An option that writes is left out on a read-only server; anywhere else the tool can write.
    readOnlyHint:
      spec.effect.readOnly && (readOnlyServer || (spec.effect.writesWith ?? []).length === 0),
    destructiveHint:
      spec.tool === "pick" || spec.tool === "pick_batch" || spec.tool === "write_families",
    idempotentHint: paid,
    openWorldHint: paid,
  };
}

type ReadContent = { uri: string; mimeType: string } & ({ text: string } | { blob: string });

/**
 * The cat tool's result, carrying the read once so it stays inside the 64 KB a read may hold
 * (design section 2): the document lists each content's `uri` and `mimeType`, and the content
 * follows it in the same order, an image as image content and anything else as an embedded
 * resource, exactly as `resources/read` returns it.
 */
export function catResult(document: Record<string, unknown>): CallToolResult {
  const contents = document["contents"];
  if (!Array.isArray(contents)) {
    return {
      content: [{ type: "text", text: JSON.stringify(document) }],
      structuredContent: document,
      isError: document["ok"] !== true,
    };
  }
  const read = contents as ReadContent[];
  const listed = {
    ...document,
    contents: read.map(({ uri, mimeType }) => ({ uri, mimeType })),
  };
  return {
    content: [
      { type: "text", text: JSON.stringify(listed) },
      ...read.map((c) =>
        "blob" in c && c.mimeType.startsWith("image/")
          ? { type: "image" as const, data: c.blob, mimeType: c.mimeType }
          : { type: "resource" as const, resource: c },
      ),
    ],
    structuredContent: listed,
    isError: document["ok"] !== true,
  };
}

/** A tool call's arguments with the server's scripted provider and work item filled in. */
function commandArgs(spec: CommandSpec, args: Arguments, ctx: RunContext): Arguments {
  const properties = spec.input.properties;
  return {
    ...(ctx.providerScript !== undefined &&
      "providerScript" in properties && { providerScript: ctx.providerScript }),
    ...(ctx.workItem !== undefined && "workItem" in properties && { workItem: ctx.workItem }),
    ...args,
  };
}

/**
 * What a call running as an MCP task is given: the task's cancel signal, and where its progress
 * goes, the task's status message, the request having been answered already.
 */
interface TaskWork {
  signal: AbortSignal;
  status: (message: string) => void;
}

/**
 * The context of one tool call: a request that carries a progressToken gets the run's progress
 * as `notifications/progress` while its client is connected. A notification the client can no
 * longer receive is dropped; the run goes on (design section 9).
 */
function withProgress(ctx: RunContext, request: ServerContext, task?: TaskWork): RunContext {
  if (task)
    return {
      ...ctx,
      signal: task.signal,
      progress: (update) => task.status(update.message),
    };
  const progressToken = request.mcpReq._meta?.progressToken;
  if (progressToken === undefined) return ctx;
  return {
    ...ctx,
    progress: (update) => {
      try {
        request.mcpReq
          .notify({ method: "notifications/progress", params: { progressToken, ...update } })
          .catch(() => {});
      } catch {
        // The client is gone; the run goes on without it.
      }
    },
  };
}

function packageInfo(): { name: string; version: string } {
  return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    name: string;
    version: string;
  };
}

/**
 * The contact sheet a result names (`runDir` and `contactSheet`), or find's numbered sheet
 * (`sheet`), as MCP image content.
 */
async function contactImage(
  document: Record<string, unknown>,
): Promise<Array<{ type: "image"; data: string; mimeType: string }>> {
  const { runDir, contactSheet, sheet, command } = document;
  const path =
    command === "find" && typeof sheet === "string"
      ? sheet
      : typeof runDir === "string" && typeof contactSheet === "string"
        ? join(runDir, contactSheet)
        : undefined;
  if (path === undefined) return [];
  try {
    const bytes = await readFile(path);
    return [{ type: "image", data: bytes.toString("base64"), mimeType: "image/png" }];
  } catch {
    return [];
  }
}

/**
 * How long a confirmation form stays answerable: a person who walks away and comes back the next
 * day still finds it. A request that changed meanwhile is refused on re-entry by its digest.
 */
export const FORM_TTL_SECONDS = 24 * 60 * 60;

/**
 * How long a call waits for a person to answer a confirmation form: long enough to read a contact
 * sheet and choose, short enough that a client that never shows the form loses minutes, not a
 * session. On expiry the call ends as for a client without forms: the request is saved pending and
 * the call exits 8 `confirmation_required`, with nothing recorded as accepted or declined.
 */
export const FORM_WAIT_MS = 5 * 60 * 1000;

/** The forms one 2025-era call may send before it ends as for a client without forms. */
const LEGACY_FORM_ROUNDS = 8;

/** The codec that seals each confirmation form's state for `FORM_TTL_SECONDS`, under `key`. */
export function formStateCodec(
  key: Uint8Array = randomBytes(32),
): RequestStateCodec<SealedRequest> {
  return createRequestStateCodec<SealedRequest>({ key, ttlSeconds: FORM_TTL_SECONDS });
}

/**
 * The context of one tool call: the server's log, environment, provider script and work item, with
 * the developer settings loaded now (src/commands/context.ts), so a change written by
 * settings_change or by hand holds from the next call. The settings file is checked against the
 * call's target and input files too.
 */
async function callContext(
  server: RunContext,
  args: Arguments,
  spec?: CommandSpec,
): Promise<RunContext> {
  return createRunContext({
    log: server.log,
    ...(spec?.reportsPacks && { tolerantPacks: true }),
    ...(server.env && { env: server.env }),
    ...(server.providerScript !== undefined && { providerScript: server.providerScript }),
    ...(server.workItem !== undefined && { workItem: server.workItem }),
    ...settingsScope(args),
  });
}

/**
 * Whether a call can spend under the settings it reads at the call (as `callTool` does), not the
 * server's settings at startup. Settings that fail to load leave the call to report that itself.
 */
async function paidNow(spec: CommandSpec, ctx: RunContext, args: Arguments): Promise<boolean> {
  if (!isPaid(spec)) return false;
  if (spec.spendsWith === undefined) return true;
  try {
    return canSpend(spec, await callContext(ctx, commandArgs(spec, args, ctx), spec));
  } catch {
    return false;
  }
}

/**
 * The tree's search paths, while a loaded extension fills the search slot: each runs the `find`
 * command's own search (settings read at the call, like every tool call), so the paths and the
 * command return the same hits. A resource read writes no sheet and never spends.
 */
function searchRunner(ctx: RunContext, dir: string): SearchRunner | undefined {
  if (ctx.extensions?.search === undefined) return undefined;
  return async (query) => {
    const call = await callContext(ctx, {});
    const { fields } = await runFind({ ...query, target: dir }, call, { sheet: false });
    return fields;
  };
}

/**
 * `ls`, `cat` and the search commands read the tree the server serves unless the call names
 * another project.
 */
function browseArgs(spec: CommandSpec, args: Arguments, tree: TreeServer): Arguments {
  const browses = spec.tool === "ls" || spec.tool === "cat" || spec.requires === "search";
  if (!browses || args["target"] !== undefined) return args;
  return { ...args, target: tree.dir };
}

/** The context with each progress update also checking the tree for changes the call made. */
function withTreeProgress(ctx: RunContext, check: () => void): RunContext {
  const report = ctx.progress;
  return {
    ...ctx,
    progress: (update) => {
      report?.(update);
      check();
    },
  };
}

/** A confirmation form a request asked after its running answer, kept until its state expires. */
interface LateForm {
  form: Awaited<ReturnType<typeof inputRequired>>;
  until: number;
}

const lateFormsByCodec = new WeakMap<object, Map<string, LateForm>>();

/** The late forms minted with `codec`, by tool and arguments digest. */
function lateForms(codec: object): Map<string, LateForm> {
  let forms = lateFormsByCodec.get(codec);
  if (!forms) lateFormsByCodec.set(codec, (forms = new Map()));
  return forms;
}

/** The key of the inputRequired form a confirmation is asked under. */
const FORM_KEY = "confirm";

/** The person's response to the form a call's sealed state asked, when the client sent one. */
function formAnswer(request: ServerContext): FormAnswer | undefined {
  const view = inputResponse(request.mcpReq.inputResponses, FORM_KEY);
  if (view.kind !== "elicit") return undefined;
  return { action: view.action, ...(view.content && { content: view.content }) };
}

/**
 * What one run of a call is given: the sealed state and answer it resumes from, and whether a form
 * may be asked (a client that declares none is never asked).
 */
interface Turn {
  sealed?: SealedRequest;
  answer?: FormAnswer;
  form: boolean;
}

/** A request no answer covered: the form to show and the state sealing it. */
interface Asked {
  sealed: SealedRequest;
  form: ElicitRequestFormParams;
}

function isAsked(result: Outcome | Asked): result is Asked {
  return "form" in result && "sealed" in result;
}

/** The outcome with `formUnshown` listing `unshown`, when any line was left out of a form. */
function withUnshown(outcome: Outcome, unshown: string[] | undefined): Outcome {
  return unshown === undefined || unshown.length === 0
    ? outcome
    : { ...outcome, fields: { ...outcome.fields, formUnshown: unshown } };
}

/**
 * Runs one tool call for one turn. With `turn.form` the command gets a port answering the request
 * `turn.sealed` names (src/confirm/mcp.ts) from `turn.answer`; when it reaches a request no answer
 * covers, the result is the form to ask and the state sealing it. Without `turn.form` no form
 * can be asked: the command saves the request pending and exits 8 `confirmation_required`. A call
 * whose arguments differ from the ones its state sealed exits 2 `plan_changed`.
 */
async function callTool(
  spec: CommandSpec,
  args: Arguments,
  ctx: RunContext,
  request: ServerContext,
  server: McpServer,
  turn: Turn,
  marked: boolean,
  tree: TreeServer,
  progress: () => void = () => {},
  runStarted?: RunContext["runStarted"],
  called?: (stateDir: string) => void,
  task?: TaskWork,
): Promise<Outcome | Asked> {
  const tool = spec.tool!;
  const argsDigest = digestOf(args);
  const { sealed, answer } = turn;
  if (sealed !== undefined && (sealed.tool !== tool || sealed.args !== argsDigest)) {
    return withUnshown(
      errorOutcome(
        new PlanChangedError(`the ${tool} call changed since its confirmation form was sent`),
      ),
      sealed.unshown,
    );
  }
  const client = clientOf(request.mcpReq.envelope as Record<string, unknown> | undefined, {
    capabilities: server.server.getClientCapabilities(),
    name: server.server.getClientVersion()?.name,
    protocolVersion: server.server.getNegotiatedProtocolVersion(),
  });
  const portOptions =
    turn.form && client.form
      ? {
          ...(sealed && { sealed }),
          ...(answer && { answer }),
          fields: {
            ...(client.name !== undefined && { client: client.name }),
            ...(client.protocolVersion !== undefined && {
              protocolVersion: client.protocolVersion,
            }),
            toolMarkedRequiresUser: marked,
          },
        }
      : undefined;
  const port = spec.serverThread && portOptions ? elicitationPort(portOptions) : undefined;
  const full = commandArgs(spec, args, ctx);
  // The server's process has no terminal to ask: the form is the only channel.
  const served = withTreeProgress(withProgress(ctx, request, task), progress);
  let outcome: Outcome;
  let asked: ConfirmRequest | undefined;
  if (spec.serverThread) {
    let fresh: RunContext;
    try {
      fresh = await callContext(ctx, full, spec);
    } catch (error) {
      return withUnshown(errorOutcome(error), sealed?.unshown);
    }
    called?.(fresh.settings.stateDir);
    const callCtx: RunContext = { ...fresh, progress: served.progress };
    if (served.signal) callCtx.signal = served.signal;
    delete callCtx.prompt;
    if (port) callCtx.prompt = port;
    if (client.name !== undefined) callCtx.client = client.name;
    callCtx.via = "mcp";
    if (runStarted) callCtx.runStarted = runStarted;
    outcome = await runCommand(spec, full, callCtx);
    asked = port?.asked();
  } else {
    const worked = await runOnWorkThread(
      {
        command: spec.name,
        args: full,
        context: {
          ...(ctx.env && { env: ctx.env }),
          ...(ctx.providerScript !== undefined && { providerScript: ctx.providerScript }),
          ...(ctx.workItem !== undefined && { workItem: ctx.workItem }),
          ...(spec.reportsPacks && { tolerantPacks: true }),
        },
        ...(portOptions && { port: portOptions }),
        ...(client.name !== undefined && { client: client.name }),
      },
      {
        log: ctx.log,
        ...(served.progress && { progress: served.progress }),
        ...(runStarted && { runStarted }),
        ...(called && { called }),
        ...(served.signal && { signal: served.signal }),
      },
    );
    if (worked.contextFailed) return withUnshown(worked.outcome, sealed?.unshown);
    outcome = worked.outcome;
    asked = worked.asked;
  }
  if (asked === undefined || outcome.error?.code !== "confirmation_required") {
    // The result says how the form this call answered ended, or that none could be shown.
    // A port that asked nothing (a headless refusal) says nothing of a form; `unavailable` is
    // only for a call with no form to ask.
    const form = formOutcome(answer, outcome.error?.code, portOptions !== undefined);
    if (form === undefined) return withUnshown(outcome, sealed?.unshown);
    return withUnshown({ ...outcome, fields: { ...outcome.fields, form } }, sealed?.unshown);
  }
  let links: Awaited<ReturnType<TreeServer["candidateLinks"]>> = [];
  try {
    if (asked.kind === "pick" && typeof asked.details["run"] === "string") {
      const inputs = asked.body?.["inputs"] as { candidates?: string } | undefined;
      links = await tree.candidateLinks(asked.details["run"], inputs?.candidates);
    }
  } catch (error) {
    return withUnshown(errorOutcome(error), sealed?.unshown);
  }
  const resources = links.map(({ name, mimeType, uri }) => ({ name, mimeType, uri }));
  const shown =
    links.length === 0
      ? asked
      : { ...asked, details: { ...asked.details, candidateResources: resources } };
  // The lines this form leaves out are sealed with it, beside those of the forms before it.
  const unshown = [...(sealed?.unshown ?? []), ...formLines(shown).unshown];
  return {
    form: confirmForm(shown),
    sealed: {
      tool,
      args: argsDigest,
      kind: asked.kind,
      id: asked.id,
      ...(unshown.length > 0 && { unshown }),
    },
  };
}

/**
 * Runs a tool call asking each form through `ask`, which resolves `undefined` for a form not
 * answered within `FORM_WAIT_MS`. A form the client does not answer in time, or more forms than
 * `LEGACY_FORM_ROUNDS`, end the call with one more run with no form: it saves the request pending
 * and exits 8 `confirmation_required`. The client shows forms, so its result says `form`
 * `unanswered`, never `unavailable`, and `formUnshown` keeps the lines every sent form left out. A
 * form request the client fails, or a call its client cancelled, throws.
 */
async function callForms(
  run: (turn: Turn) => Promise<Outcome | Asked>,
  ask: (form: ElicitRequestFormParams) => Promise<FormAnswer | undefined>,
  formOpen: { pause: () => void; resume: () => void },
  first: Turn = { form: true },
): Promise<Outcome> {
  let turn: Turn = first;
  let sent: SealedRequest | undefined;
  for (let round = 0; round < LEGACY_FORM_ROUNDS; round++) {
    const result = await run(turn);
    if (!isAsked(result)) return result;
    sent = result.sealed;
    let answer: FormAnswer | undefined;
    formOpen.pause();
    try {
      answer = await ask(result.form);
    } finally {
      formOpen.resume();
    }
    if (answer === undefined) break;
    turn = { form: true, sealed: result.sealed, answer };
  }
  const ended = await run({ form: false });
  if (isAsked(ended)) throw new Error("a call without forms asked a form");
  const unanswered: Outcome =
    sent !== undefined && ended.fields["form"] === "unavailable"
      ? { ...ended, fields: { ...ended.fields, form: "unanswered" } }
      : ended;
  return withUnshown(unanswered, sent?.unshown);
}

/** Asks a form of a 2025-era client as `elicitation/create`. */
function askLegacy(
  request: ServerContext,
  server: McpServer,
): (form: ElicitRequestFormParams) => Promise<FormAnswer | undefined> {
  return async (form) => {
    try {
      const reply = await server.server.request(
        { method: "elicitation/create", params: form },
        {
          timeout: FORM_WAIT_MS,
          relatedRequestId: request.mcpReq.id,
          signal: request.mcpReq.signal,
        },
      );
      return { action: reply.action, ...(reply.content && { content: reply.content }) };
    } catch (error) {
      // Only an unanswered form becomes pending; a client's error reply stays the call's error.
      if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) return undefined;
      throw error;
    }
  };
}

/**
 * Asks a form of the task's client as an input request; a cancelled task asks no more. Input keys
 * are unique within a task, so each form after the first is asked under a key of its own.
 */
export function askTask(
  handle: TaskHandle,
): (form: ElicitRequestFormParams) => Promise<FormAnswer | undefined> {
  let round = 0;
  return async (form) => {
    round += 1;
    const key = round === 1 ? FORM_KEY : `${FORM_KEY}-${round}`;
    const asked = handle.requireInput({ [key]: inputRequired.elicit(form) });
    asked.catch(() => {});
    try {
      const replied = await within(asked, FORM_WAIT_MS);
      if (!replied) return undefined;
      const view = inputResponse(replied.value, key);
      if (view.kind !== "elicit") return undefined;
      return { action: view.action, ...(view.content && { content: view.content }) };
    } catch {
      return undefined;
    }
  };
}

/**
 * One MCP server instance with a tool per registry command that names one. Each tool runs its
 * command as the CLI does and returns the CLI's --json document as structuredContent and as text.
 * `codec` seals each confirmation form's state; one codec serves every round of a process. The
 * project's asset tree is served as resources (src/tree/serve.ts), and each tool call is checked
 * for the changes it made to it.
 */
function createServer(
  ctx: RunContext,
  codec: RequestStateCodec<SealedRequest>,
  tree: TreeServer,
  era: "legacy" | "modern",
  store: InMemoryTaskStore,
  readOnly = false,
): McpServer {
  const tasksExt = new TasksExtension(store);
  const { name, version } = packageInfo();
  const headless = ctx.settings.mode === "headless";
  // The tool list is fixed; the resource list follows the library.
  const server = new McpServer(
    { name, version },
    {
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: true, listChanged: true },
      },
      requestState: { verify: codec.verify },
      extensions: [tasksExt],
    },
  );
  // A search-only command is listed only when a loaded extension fills the search slot.
  for (const spec of availableCommands(commands, ctx.extensions)) {
    if (spec.tool === null) continue;
    if (
      readOnly &&
      !(
        spec.effect.readOnly &&
        spec.effect.spends === "never" &&
        (spec.effect.writes === "none" || spec.tool === "cat")
      )
    )
      continue;
    const schema = toolInputSchema(spec);
    // A read-only server offers no option that writes: a call naming one is refused as invalid.
    if (readOnly) for (const name of spec.effect.writesWith ?? []) delete schema.properties[name];
    const input = fromJsonSchema<Arguments>(schema);
    // tools/list shows the schema; the handler checks it, so a refusal is a result document too.
    const listed = {
      "~standard": { ...input["~standard"], validate: (value: unknown) => ({ value }) },
    };
    const marked = requiresUserInteraction(spec, headless, ctx);
    server.registerTool(
      spec.tool,
      {
        description: `${spec.summary[0]!.toUpperCase()}${spec.summary.slice(1)}.`,
        inputSchema: listed as typeof input,
        outputSchema: fromJsonSchema<Arguments>(outputSchema),
        annotations: toolAnnotations(spec, ctx, readOnly),
        ...(marked && { _meta: { "anthropic/requiresUserInteraction": true } }),
      },
      async (args, request) => {
        // `late` bounds the content beside the document: once it fires the document goes alone,
        // so a call whose command ended in time answers with its result, never running.
        const respond = async (
          outcome: Outcome | Awaited<ReturnType<typeof inputRequired>>,
          late?: Promise<undefined>,
        ) => {
          if (isInputRequiredResult(outcome)) return outcome;
          const document = resultDocument(spec.name, outcome);
          if (spec.tool === "cat") return catResult(document);
          const extras = async () => {
            // The run's contact sheet goes with the result as image content (design section 10).
            const sheet = await contactImage(document);
            const links =
              document["ok"] === true && typeof document["runDir"] === "string"
                ? await tree.candidateLinks(document["runDir"])
                : [];
            const previews =
              document["ok"] === true && typeof document["runDir"] === "string"
                ? await tree.candidatePreviews(document["runDir"])
                : [];
            return [...sheet, ...links, ...previews];
          };
          const preparing = extras();
          void preparing.catch(() => {});
          const extra = late ? ((await Promise.race([preparing, late])) ?? []) : await preparing;
          return {
            content: [{ type: "text" as const, text: JSON.stringify(document) }, ...extra],
            structuredContent: document,
            isError: document["ok"] !== true,
          };
        };
        const checked = await input["~standard"].validate(args ?? {});
        if (checked.issues) {
          return respond(
            errorOutcome(
              new InputError(
                `invalid ${spec.tool} input: ${checked.issues.map((i) => i.message).join("; ")}`,
              ),
            ),
          );
        }
        const callArgs = browseArgs(spec, args ?? {}, tree);
        const formKey = `${spec.tool}\n${digestOf(callArgs)}`;
        const sealed = era === "legacy" ? undefined : request.mcpReq.requestState<SealedRequest>();
        const answer = era === "legacy" ? undefined : formAnswer(request);
        const runs: StartedRun[] = [];
        // The task is kept under the state directory of the settings the call read.
        let stateDir = ctx.settings.stateDir;
        // Whether the call can spend is read from the settings the call itself reads (a hosted
        // embedder makes search_index paid); a task-capable client gets a task for it.
        if (
          era === "modern" &&
          declaresTasksExtension(request) &&
          (await paidNow(spec, ctx, callArgs))
        ) {
          // The task asks any form itself: a form kept for a repeat of a running answer is spent.
          lateForms(codec).delete(formKey);
          const created = await tasksExt.create(request);
          const handle = store.handle(created.taskId);
          const task: TaskWork = {
            signal: handle.signal,
            status: (message) => void handle.status(message).catch(() => {}),
          };
          const work = tree.around(
            spec.tool!,
            (progress) =>
              callForms(
                (turn) =>
                  callTool(
                    spec,
                    callArgs,
                    ctx,
                    request,
                    server,
                    turn,
                    marked,
                    tree,
                    progress,
                    (started) => runs.push(started),
                    (dir) => (stateDir = dir),
                    task,
                  ),
                askTask(handle),
                { pause: () => {}, resume: () => {} },
                { form: true, ...(sealed && { sealed }), ...(answer && { answer }) },
              ),
            (result) => result.exitCode === 0,
          );
          const settled = work.then(
            (done): Outcome => ({ ...done, command: done.command ?? spec.name }),
            (error): Outcome => ({ ...errorOutcome(error), command: spec.name }),
          );
          startTask(() => stateDir, spec.tool!, runs, settled, !readOnly, created.taskId);
          void settled
            .then(async (outcome) => handle.complete((await respond(outcome)) as CallToolResult))
            .catch((error) =>
              handle
                .fail({
                  code: -32603,
                  message: redact(error instanceof Error ? error.message : String(error)),
                })
                .catch(() => {}),
            );
          return created;
        }
        // A form that came after this request's running answer: repeating the request shows it.
        if (era !== "legacy" && !sealed && !answer) {
          const kept = lateForms(codec).get(formKey);
          lateForms(codec).delete(formKey);
          if (kept && kept.until > Date.now()) return kept.form;
        }
        // The whole request is bounded, reconciliation and planning included; past the deadline a
        // finished command's result goes without its images. The clock stops only while a form
        // waits on the person, whose own wait (FORM_WAIT_MS) holds.
        const deadline = pausableDeadline(ANSWER_WITHIN_MS);
        const work = tree.around(
          spec.tool!,
          async (progress) => {
            const run = (turn: Turn) =>
              callTool(
                spec,
                callArgs,
                ctx,
                request,
                server,
                turn,
                marked,
                tree,
                progress,
                (started) => runs.push(started),
                (dir) => (stateDir = dir),
              );
            if (era === "legacy") return callForms(run, askLegacy(request, server), deadline);
            const result = await run({
              form: true,
              ...(sealed && { sealed }),
              ...(answer && { answer }),
            });
            if (!isAsked(result)) return result;
            return inputRequired({
              inputRequests: { [FORM_KEY]: inputRequired.elicit(result.form) },
              requestState: await codec.mint(result.sealed),
            });
          },
          (result) => !isInputRequiredResult(result) && result.exitCode === 0,
        );
        const ended = work.then((value) => ({ value }));
        void ended.catch(() => {});
        const early = await Promise.race([ended, deadline.late]);
        if (early) {
          try {
            return await respond(early.value, deadline.late);
          } finally {
            deadline.stop();
          }
        }
        deadline.stop();
        const settled = work.then(
          (done): Outcome => {
            if (!isInputRequiredResult(done))
              return { ...done, command: done.command ?? spec.name };
            lateForms(codec).set(formKey, {
              form: done,
              until: Date.now() + FORM_TTL_SECONDS * 1000,
            });
            return refusal(
              "confirmation_required",
              `${spec.tool} asked for a confirmation after it answered running; call ${spec.tool} again with the same arguments and it shows the form at once`,
              {},
              `call ${spec.tool} again with the same arguments to confirm`,
            );
          },
          (error): Outcome => ({ ...errorOutcome(error), command: spec.name }),
        );
        const taskId = startTask(() => stateDir, spec.tool!, runs, settled, !readOnly);
        const document = resultDocument(
          spec.name,
          runningOutcome({ taskId, tool: spec.tool!, status: "working", runs }),
        );
        return {
          content: [{ type: "text", text: JSON.stringify(document) }],
          structuredContent: document,
          isError: false,
        };
      },
    );
  }
  tree.attach(server, era);
  return server;
}

/**
 * Serves the tools, and the asset tree of the project at `target` (else the working directory's
 * Git top level) as resources, over MCP stdio with the official SDK until the input closes; no
 * logs on stdout. Refuses (exit 2 `key_tracked`) to start when a tracked file of the working
 * directory's repository holds a key. A refused environment variable does not stop it: every
 * command that sends a key refuses until a person allows it once (`settings_change` with
 * `allowEnvironment`).
 */
export async function serveMcp(
  ctx: RunContext,
  input: Readable = process.stdin,
  output: Writable = process.stdout,
  options: { target?: string; readOnly?: boolean } = {},
): Promise<void> {
  checkTrackedKeys(process.cwd(), { settings: ctx.settings, ...(ctx.env && { env: ctx.env }) });
  const ended = new Promise<void>((done) => {
    input.once("end", done);
    input.once("close", done);
  });
  // A per-process key: stdio serves every round of a confirmation form in this one process.
  const codec = formStateCodec();
  // One store per process: a run outlives the connection that started it, as a running answer does.
  const store = new InMemoryTaskStore({ createTaskId: newTaskId });
  const dir = projectDir(options.target);
  const handle = serveStdio(
    ({ era }) =>
      createServer(
        ctx,
        codec,
        new TreeServer(
          dir,
          ctx.settings.stateDir,
          options.readOnly ? undefined : searchRunner(ctx, dir),
          ctx.extensions,
        ),
        era,
        store,
        options.readOnly,
      ),
    {
      transport: new StdioServerTransport(input, output),
      onerror: (error) => ctx.log(redact(`mcp: ${error.message}`)),
    },
  );
  await ended;
  await handle.close();
}
