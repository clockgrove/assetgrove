import { useLimitLines } from "../use-limits.ts";
/**
 * The executor of a paid command (design section 9). For a real run it makes the free plan step,
 * refuses a forecast over the cap, creates the run directory `<runs>/r-<16 hex>/` with
 * `request.json`, takes its `lock`, and then either returns the finished run (`reused: true`) or
 * runs the command inside the run's journal scope, so every provider call already answered is
 * answered from `calls/` and only missing calls are paid for. It writes `state.json` as the run
 * moves and `run.json` when it ends, and reports progress to a connected client.
 *
 * Checked where money is spent (design section 7): before the first reservation and on every
 * resume, a request that can spend is confirmed (`requireConfirmation`: headless settings, the
 * record of its digest, a prior confirmation the command names, the TTY, else exit 8), and the
 * run's scope carries the clearance `Caller` requires for every paid call. The record is copied
 * into `run.json`. A confirmation pays for one run: its first run binds it to the run directory,
 * and the run finishing consumes it, so the same request in another directory asks again. A
 * request whose forecast is 0 on free providers needs no confirmation.
 *
 * The run executes in the process that received the request: there is no detached process.
 */
import { PlanChangedError } from "../errors.ts";
import { existsSync, readFileSync } from "node:fs";
import { readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { checkStoreEnvironment } from "../commands/context.ts";
import { resolveRunStores, StorageError } from "../storage.ts";
import { checkpointRun } from "./archive.ts";
import { CONTACT_SHEET_FILE } from "../contact.ts";
import { previewFields, runPreviews } from "../previews.ts";
import type { Outcome, RunContext } from "../commands/types.ts";
import { createProviders } from "../providers/adapter.ts";
import { loadScript } from "../providers/script.ts";
import {
  finishRunReconcile,
  isHeld,
  recordReconcile,
  runReconcileOf,
  startRunReconcile,
} from "../reconcile.ts";
import type { ReconcileContext, ReconcileEntry, RunCaps, RunReconcile } from "../reconcile.ts";
import { Budget, capFromClause } from "../budget.ts";
import { Caller } from "../calls.ts";
import { checkPromptModel } from "../policy/model.ts";
import type { PromptPart, PromptPolicyRecord } from "../policy/text.ts";
import { providerSet, spendLedger } from "../providers/index.ts";
import { SpendHoldError, ledgerFor, type SpendLedger } from "../spend.ts";
import { bindConfirmation, digestOf, gateOf, requireConfirmation } from "../confirm/index.ts";
import type { ConfirmGate, KindRequest } from "../confirm/index.ts";
import { dollars } from "../confirm/prompt.ts";
import type { ConfirmationRecord } from "../types.ts";
import { DEFAULT_ROUND, spendProfileOf, policyPartsOf, promptPolicyCutOf } from "./plan.ts";
import type { WorkPlan } from "./plan.ts";
import {
  RUN_RECORD_FILE,
  modelRuns,
  openRunDir,
  recordLocalImages,
  runIdOfDir,
  writeRunRecord,
} from "./dir.ts";
import { localReads } from "../local-use.ts";
import { Journal, withRunScope } from "./journal.ts";
import type { RunScope } from "./journal.ts";
import { RunInProgressError, acquireRunLock } from "./lock.ts";

export const STATE_FILE = "state.json";

function runArchive(ctx: RunContext, runDir: string, runId: string, resuming = false) {
  const storage = ctx.settings.storage;
  const failures: { record: string; code: string }[] = [];
  if (storage?.runs?.archive !== "automatic") return { failures };
  // Concurrent provider answers share a single chain of snapshots under the run lock.
  let pending = Promise.resolve();
  function checkpoint(record: string, dir?: string) {
    if (dir !== undefined && resolve(dir) !== resolve(runDir)) return Promise.resolve();
    pending = pending.then(async () => {
      try {
        checkStoreEnvironment(ctx);
        const stores = resolveRunStores(
          storage!,
          ctx.settings.stateDir,
          resolve("."),
          runId,
          ctx.env,
        );
        await checkpointRun(runDir, stores, resuming);
      } catch (error) {
        failures.push({
          record,
          code: error instanceof StorageError ? error.code : "storage_failed",
        });
      }
    });
    return pending;
  }
  return { failures, checkpoint };
}

/** A standalone staging command has written its candidate and record without an executor lock. */
export async function archiveStagedRun(ctx: RunContext, runDir: string) {
  const runId = runIdOfDir(runDir);
  const { checkpoint, failures } = runArchive(ctx, runDir, runId);
  if (!checkpoint) return {};
  try {
    const lock = acquireRunLock(runDir);
    try {
      await checkpoint(RUN_RECORD_FILE);
    } finally {
      lock.release();
    }
  } catch (error) {
    failures.push({
      record: RUN_RECORD_FILE,
      code: error instanceof RunInProgressError ? "run_in_progress" : "storage_failed",
    });
  }
  if (!failures.length) return {};
  ctx.log(`Run archive incomplete: retry with runs push ${runId}`);
  return { archiveFailures: failures };
}

export type RunStatus = "running" | "finished" | "failed";

/** A run's state (`state.json`): where it is, who runs it and, once it ends, how it ended. */
export interface RunState {
  runId: string;
  command: string;
  digest: string;
  status: RunStatus;
  pid: number;
  startedAt: string;
  finishedAt?: string;
  exitCode?: number;
  /** How many times the request has been executed in this directory, resumes included. */
  attempts: number;
  /** The outcome a finished run returns again when the request is repeated. */
  outcome?: { exitCode: number; fields: Record<string, unknown>; human: string; error?: unknown };
}

/** The state of a run directory, or undefined when it has none or it cannot be read. */
export function readRunState(runDir: string): RunState | undefined {
  try {
    return JSON.parse(readFileSync(join(runDir, STATE_FILE), "utf8")) as RunState;
  } catch {
    return undefined;
  }
}

async function writeState(runDir: string, state: RunState): Promise<void> {
  await writeFile(join(runDir, STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
}

/** The outcome of a refusal before the run starts. */
function refused(
  code: "cap_refused" | "run_in_progress" | "spend_hold",
  message: string,
  exitCode: number,
  fields: Record<string, unknown> = {},
) {
  return { exitCode, fields, human: "", error: { code, message } } satisfies Outcome;
}

// Failed lettering and unanswered checks still have a retained picture to review.
function listPreviews(outcome: Outcome): boolean {
  const run = outcome.fields["run"] as { rejections?: unknown } | undefined;
  const rejected = outcome.fields["rejections"] ?? run?.rejections;
  return (
    outcome.exitCode === 0 ||
    (Array.isArray(rejected) &&
      rejected.some(
        (c) =>
          c?.file &&
          Array.isArray(c.reasons) &&
          c.reasons.some((r: { words?: unknown; notMade?: true }) => r?.words || r?.notMade),
      ))
  );
}

async function resultPreviews(command: string, plan: WorkPlan, outcome: Outcome) {
  const children = modelRuns(command, outcome.fields, plan.runDir, plan.digest);
  if (!children.length) return previewFields(await runPreviews(plan.runDir));
  const previews = [];
  const skipped = [];
  const errors = [];
  for (const { runDir } of children) {
    const found = await runPreviews(runDir);
    if ("previewsError" in found) errors.push(`${runDir}: ${found.previewsError}`);
    else {
      previews.push(...found.previews);
      skipped.push(...found.skipped);
    }
  }
  return {
    ...previewFields({ previews, skipped }),
    ...(errors.length && { previewsError: errors.join("\n") }),
  };
}

/** The fields every executed run adds to its command's result. */
/** A result's fields that `previewFields` writes, listed afresh when a finished run is reused. */
const PREVIEW_FIELDS = new Set(["previews", "previewsSkipped", "previewsError"]);

function runFields(plan: WorkPlan, reused: boolean): Record<string, unknown> {
  return {
    runId: runIdOfDir(plan.runDir),
    runDir: plan.runDir,
    digest: plan.digest,
    reused,
  };
}

/** Whether a request needs a spend confirmation: all but a forecast of 0 on free providers. */
export function needsSpendConfirmation(plan: WorkPlan): boolean {
  return plan.paid || plan.forecastUsd > 0;
}

/**
 * What a person is shown for a spend request: its summary, flat fields and lines (one per kind of
 * call, with its count and the estimate of each), from the digest body's own fields (so
 * `assetgrove confirm` can rebuild them from a verified body) plus, when the WorkPlan is at hand,
 * its candidate count, which the digest does not cover.
 */
export function spendShown(
  id: string,
  body: {
    command: string;
    jobs: WorkPlan["jobs"];
    forecastUsd: number;
    capUsd: number;
    options?: Record<string, unknown>;
  },
  candidates?: number,
): {
  summary: string;
  question: string;
  points: string[];
  details: Record<string, unknown>;
  lines: string[];
  terms?: string[];
} {
  const limits = useLimitLines(body.jobs);
  const providers = [...new Set(body.jobs.map((j) => j.provider).filter(Boolean))];
  const names = providers.map((p) => p.charAt(0).toUpperCase() + p.slice(1));
  const question = `Spend about ${dollars(body.forecastUsd)}${names.length > 0 ? ` on ${names.join(" and ")}` : ""}?`;
  const points = [
    `For ${body.command}`,
    ...body.jobs.map(
      (j) =>
        `${j.count} ${j.operation}${j.purpose ? " " + j.purpose : ""} call${j.count === 1 ? "" : "s"}, about ${dollars(j.estimatedCostUsd)} each`,
    ),
    `Cap ${dollars(body.capUsd)} for this run`,
    ...(candidates !== undefined ? [`${candidates} candidate${candidates === 1 ? "" : "s"}`] : []),
  ];
  const region = body.options?.["region"];
  const regions =
    Array.isArray(region) && region.every((r) => typeof r === "string")
      ? (region as string[])
      : undefined;
  const summary = `${body.command} would spend up to $${body.forecastUsd.toFixed(4)} (cap $${body.capUsd.toFixed(2)})`;
  return {
    question,
    ...(limits.length && { terms: limits }),
    points,
    summary: regions
      ? `${summary}; regions: ${regions.map((r, i) => `${i + 1}) ${r}`).join("; ")}`
      : summary,
    details: {
      command: body.command,
      jobs: body.jobs,
      ...(limits.length && { useLimits: limits }),
      ...(candidates !== undefined && { candidates }),
      ...(regions && { regions }),
      forecastUsd: body.forecastUsd,
      capUsd: body.capUsd,
      providers,
      digest: id,
    },
    lines: [
      ...limits,
      ...body.jobs.map(
        (j) =>
          `${j.operation}${j.purpose ? " " + j.purpose : ""}: ${j.count} call${j.count === 1 ? "" : "s"} to ${j.model}${j.provider ? ` (${j.provider})` : ""}, $${j.estimatedCostUsd.toFixed(4)} each`,
      ),
      ...(candidates !== undefined ? [`candidates: ${candidates}`] : []),
    ],
  };
}

/** The spend request of a WorkPlan: its digest body, and what a person is shown. */
export function spendRequest(command: string, round: number, plan: WorkPlan): KindRequest {
  const body = {
    command,
    round,
    inputs: plan.inputs,
    options: plan.options,
    jobs: plan.jobs,
    forecastUsd: plan.forecastUsd,
    capUsd: plan.capUsd,
    policyTextSha256: plan.policyTextSha256,
  };
  return {
    kind: "spend",
    id: plan.digest,
    ...spendShown(plan.digest, body, plan.candidates),
    body,
  };
}

/** A validator asks after generation, so its call needs its own confirmation under the same cap. */
export async function withValidatorSpend<T>(
  input: {
    job: WorkPlan["jobs"][number];
    paid: boolean;
    runId: string;
    runDir: string;
    image: string;
    question: string;
    capUsd: number;
    priorSpentUsd: number;
    ledger: SpendLedger | undefined;
  },
  gate: ConfirmGate,
  run: (budget: Budget, index: number) => Promise<T>,
  saveSpend: (spentUsd: number) => Promise<void>,
): Promise<T> {
  const { job, paid, runId, image, question, capUsd } = input;
  const runDir = await realpath(input.runDir);
  const journal = new Journal(runDir, runId);
  const scope: RunScope = { journal };
  const budget = await withRunScope(scope, async () => new Budget(capUsd, input.ledger));
  const previous = journal.validatorCheckpoint();
  const request = digestOf({ job, image, question });
  const journaledUsd = journal.spentUsd();
  // Direct stages can have generation spend outside the journal. Keep that baseline and
  // count later answers plus Budget's unanswered reservations exactly once. On an
  // interrupted identical request Caller adds the answer itself when it replays the key.
  const resumed = previous?.request === request && !previous.finished;
  const recovered = previous
    ? previous.priorSpentUsd + Math.max(0, journaledUsd - previous.journaledUsd)
    : journaledUsd;
  const priorSpentUsd = resumed
    ? previous.priorSpentUsd
    : Math.max(recovered, input.priorSpentUsd - budget.unansweredUsd);
  const index = resumed ? previous.index : (previous?.index ?? 0) + 1;
  const checkpoint = { request, index, priorSpentUsd, journaledUsd, finished: false };
  const forecastUsd = job.estimatedCostUsd;
  let started = false;
  try {
    budget.addPrior(priorSpentUsd, "the generating run");
    if (!resumed) budget.check(forecastUsd, "the validator decision");
    if (paid || forecastUsd > 0) {
      const body = {
        command: job.operation,
        round: DEFAULT_ROUND,
        inputs: { image, question },
        options: { runId, runDir, priorSpentUsd, index },
        jobs: [job],
        forecastUsd,
        capUsd,
      };
      const digest = digestOf(body);
      const record = await requireConfirmation(
        { kind: "spend", id: digest, ...spendShown(digest, body), body },
        gate,
        { runDir },
      );
      scope.clearance = { digest, record };
    }
    if (!resumed) journal.writeValidatorCheckpoint(checkpoint);
    started = true;
    return await withRunScope(scope, () => run(budget, index));
  } finally {
    await saveSpend(
      Math.max(input.priorSpentUsd, budget.spentUsd, recovered + budget.unansweredUsd),
    );
    if (scope.clearance) {
      await bindConfirmation(gate.settings.configDir, scope.clearance.digest, "run", runDir, true);
    }
    if (started)
      journal.writeValidatorCheckpoint({ ...(resumed ? previous : checkpoint), finished: true });
  }
}

/** The policy request of a borderline prompt-policy answer: what a person confirms to go on. */
export function policyRequest(
  command: string,
  plan: Pick<WorkPlan, "digest" | "policyTextSha256">,
  record: Pick<PromptPolicyRecord, "model" | "probability">,
): KindRequest {
  const body = {
    command,
    digest: plan.digest,
    policyTextSha256: plan.policyTextSha256,
    model: record.model ?? "",
    probability: record.probability ?? 0,
  };
  return {
    kind: "policy",
    id: digestOf(body),
    question: `Go on with this ${command} request the policy check calls borderline?`,
    points: [
      "Confirm it asks for no copy of a protected style, work, character or person.",
      `The check gives it ${body.probability.toFixed(2)}.`,
    ],
    summary: `the ${command} request reads as borderline to the prompt-policy check (model ${body.model} gives ${body.probability.toFixed(2)}): confirm it asks for no copy of a protected style, work, character or person`,
    details: { ...body },
    body,
  };
}

/**
 * Asks a person to clear a borderline request (exit 8 `confirmation_required` when no one does;
 * headless settings do not). The cleared record names the confirmation.
 */
async function clearBorderline(
  ctx: RunContext,
  plan: WorkPlan,
  command: string,
  record: PromptPolicyRecord,
): Promise<PromptPolicyRecord> {
  const cleared = await requireConfirmation(policyRequest(command, plan, record), gateOf(ctx), {
    person: true,
  });
  return { ...record, clearedBy: { id: cleared.digest, method: cleared.method } };
}

async function previousPick(
  path: string,
  runId: string,
  replacements?: import("../loop.ts").RunRecord["candidates"],
) {
  try {
    const record = JSON.parse(await readFile(path, "utf8")) as import("../loop.ts").RunRecord;
    const { picked } = record;
    if (record.runId !== runId || !picked) return;
    // An ordinary checkpoint can still be waiting for the picked candidate.
    // A restaged set has all its candidates, but their IDs can be reused.
    if (replacements) {
      const original = record.candidates.find((candidate) => candidate.id === picked.candidateId);
      const replacement = replacements.find((candidate) => candidate.id === picked.candidateId);
      if (!original?.sha256 || original.sha256 !== replacement?.sha256) return;
    }
    return picked;
  } catch (error) {
    // A failed attempt can leave no record or a truncated one.
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT")
      return undefined;
    throw error;
  }
}

/** Adds the confirmation to the run's `run.json`, whoever wrote it. */
async function recordConfirmation(runDir: string, record: ConfirmationRecord): Promise<void> {
  const path = join(runDir, RUN_RECORD_FILE);
  let run: Record<string, unknown>;
  try {
    run = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  } catch {
    return;
  }
  await writeFile(path, `${JSON.stringify({ ...run, confirmation: record }, null, 2)}\n`);
}

/**
 * A person's yes covers the files as they were when they were asked, and `run` reads them again:
 * one that changed meanwhile makes another request, refused here (exit 2 `plan_changed`) to be
 * asked for anew. Called after every question a run asks, before the calls it allows.
 */
async function requireUnchanged(options: {
  command: string;
  plan: WorkPlan;
  replan?: () => Promise<Pick<WorkPlan, "digest">>;
}): Promise<void> {
  if (options.replan === undefined) return;
  if ((await options.replan()).digest !== options.plan.digest)
    throw new PlanChangedError(
      `the files or settings of this ${options.command} request changed while it was being confirmed, so it was not run; run it again`,
    );
}

/**
 * Executes a paid command's request: `plan` is its free plan step, `run` its real run. A thrown
 * error becomes an outcome through `toOutcome`. `prior` names an earlier confirmation that covers
 * this request (apply's plan); `round` is the request's round, part of its digest.
 */
export async function executeRun(options: {
  command: string;
  plan: WorkPlan;
  ctx: RunContext;
  run: (ctx: RunContext) => Promise<Outcome>;
  toOutcome: (error: unknown) => Outcome;
  /** Plans the request again from the files as they are now, to compare with the one confirmed. */
  replan?: () => Promise<Pick<WorkPlan, "digest">>;
  /** The `--provider-script` module, which reconciling gives the scripted providers it makes. */
  providerScript?: string;
  round?: number;
  /** The work item the spend ledger counts the run's own prompt-policy call against. */
  workItem?: string;
  prior?: () => Promise<ConfirmationRecord | undefined>;
  /**
   * False when a finished run is not returned as it ended but run again in its run directory: its
   * effect can be lost (a deleted index) or its answer can age (a query over a changed index). The
   * journal still answers every call it holds, so nothing is paid twice.
   */
  replayFinished?: boolean | ((stored: Outcome) => Promise<Outcome | undefined>);
}): Promise<Outcome> {
  const { command, plan, ctx } = options;
  if (plan.forecastUsd > plan.capUsd + 1e-9)
    return refused(
      "cap_refused",
      `refused: the forecast $${plan.forecastUsd.toFixed(4)} exceeds the $${plan.capUsd.toFixed(2)} cap${capFromClause(plan.capSource)}`,
      3,
      {
        forecastUsd: plan.forecastUsd,
        capUsd: plan.capUsd,
        ...(plan.capSource && { capSource: plan.capSource }),
      },
    );
  // A paid run first retries pending reconcile lookups, then is refused while a spend hold is not
  // acknowledged (src/reconcile.ts), unless it had submitted jobs: it collects those, which spends
  // nothing new, and its first new spend ends it with the same refusal (src/calls.ts).
  let reconcileCtx: ReconcileContext | undefined;
  let reconcile: RunReconcile | undefined;
  let spendHold: SpendHoldError | undefined;
  if (plan.paid) {
    reconcileCtx = await reconcileContext(ctx, options.providerScript);
    let caps: RunCaps;
    try {
      const journal = new Journal(plan.runDir, runIdOfDir(plan.runDir));
      for (const { id, provider } of reconcileCtx.providers) {
        if (!plan.jobs.some((job) => job.provider === id)) continue;
        const versions = new Set(
          Object.values(provider.jobs ?? {}).map((job) => job.journalVersion),
        );
        for (const version of versions) if (version) journal.checkJobVersion(id, version);
      }
      caps = await runCaps(ctx, options, plan);
    } catch (error) {
      return options.toOutcome(error);
    }
    const run = {
      runId: runIdOfDir(plan.runDir),
      runDir: plan.runDir,
      providers: plan.jobs.map((j) => j.provider),
      caps,
    };
    try {
      reconcile = await startRunReconcile(reconcileCtx, run);
    } catch (error) {
      if (!(error instanceof SpendHoldError)) throw error;
      const journal = new Journal(plan.runDir, runIdOfDir(plan.runDir));
      if (!journal.openJobs().some((job) => job.handle !== undefined))
        return refused("spend_hold", error.message, 3);
      spendHold = error;
      // The jobs it collects settle in the ledger, and its end compares them with the provider.
      reconcile = runReconcileOf(reconcileCtx, run);
    }
  }
  await openRunDir(plan);
  let lock;
  try {
    lock = acquireRunLock(plan.runDir);
  } catch (error) {
    if (error instanceof RunInProgressError) return refused("run_in_progress", error.message, 2);
    throw error;
  }
  try {
    const runId = runIdOfDir(plan.runDir);
    const previous = readRunState(plan.runDir);
    const saved = previous?.status === "finished" ? previous.outcome : undefined;
    let stored: Outcome | undefined;
    if (saved && options.replayFinished !== false) {
      stored = { exitCode: saved.exitCode, fields: saved.fields, human: saved.human };
      if (typeof options.replayFinished === "function")
        stored = await options.replayFinished(stored);
    }
    if (stored) {
      if (stored.fields["archiveFailures"])
        ctx.log(`Run archive incomplete: retry with runs push ${runId}`);
      ctx.progress?.({ progress: 1, total: 1, message: `run ${runId} reused` });
      // The previews are listed again from the run's files as they are now: a candidate whose
      // staged bytes changed since, and the shared picture that shows it, are left out.
      const listed = listPreviews(stored);
      const kept = Object.fromEntries(
        Object.entries(stored.fields).filter(([key]) => !listed || !PREVIEW_FIELDS.has(key)),
      );
      const previews = listed ? await resultPreviews(command, plan, stored) : {};
      return {
        ...stored,
        fields: { ...kept, ...runFields(plan, true), ...previews },
      };
    }
    // Before the first reservation and on every resume: no confirmation, no run (exit 8).
    let confirmation: ConfirmationRecord | undefined;
    if (needsSpendConfirmation(plan)) {
      try {
        confirmation = await requireConfirmation(
          spendRequest(command, options.round ?? DEFAULT_ROUND, plan),
          gateOf(ctx),
          { ...(options.prior && { prior: options.prior }), runDir: plan.runDir },
        );
        await requireUnchanged(options);
      } catch (error) {
        return options.toOutcome(error);
      }
    }
    const state: RunState = {
      runId,
      command,
      digest: plan.digest,
      status: "running",
      pid: process.pid,
      startedAt: new Date().toISOString(),
      attempts: (previous?.attempts ?? 0) + 1,
    };
    await writeState(plan.runDir, state);
    ctx.runStarted?.({ runId, runDir: plan.runDir });
    // A partial success can have been picked before a missing check is retried.
    // Keep that record until the first replacement checkpoint, even if resume stops early.
    const path = join(plan.runDir, RUN_RECORD_FILE);
    const picked = previous ? await previousPick(path, runId) : undefined;
    if (!picked) await rm(path, { force: true });
    await rm(join(plan.runDir, CONTACT_SHEET_FILE), { force: true });

    const { failures, checkpoint } = runArchive(ctx, plan.runDir, runId, previous !== undefined);
    await checkpoint?.(STATE_FILE);
    const progress = progressReporter(plan, ctx);
    const journal = new Journal(plan.runDir, runId);
    const slotOwner = plan.paid ? digestOf(await realpath(plan.runDir)) : undefined;
    if (previous && slotOwner) spendLedger(ctx, options.workItem).releaseUnused(slotOwner);
    const scope: RunScope = {
      ...(slotOwner && { slotOwner }),
      journal,
      ...(previous && { previousPick }),
      ...(checkpoint && { checkpoint }),
      onCall: progress.onCall,
      ...(ctx.signal !== undefined && { signal: ctx.signal }),
      ...(confirmation && { clearance: { digest: plan.digest, record: confirmation } }),
      ...(spendHold && { spendHold }),
    };
    let promptPolicy = plan.promptPolicy;
    let outcome: Outcome;
    try {
      outcome = await withRunScope(scope, async () => {
        // The run's first job (design section 16): the prompt policy's model check, before any
        // other call. A refusal exits 9; a check that cannot run exits 4 (fails closed). When it
        // objects only to model-written text, the record's `fallback` tells the command to use
        // the template's prompt in its place.
        const text = policyPartsOf(plan);
        if (text !== undefined && plan.promptPolicy !== undefined) {
          try {
            const checked = await promptPolicyCheck(ctx, options, plan, text, plan.promptPolicy);
            scope.promptPolicy = checked.record;
            scope.priorSpentUsd = checked.spentUsd;
          } catch (error) {
            const refusedRecord = (error as { policy?: PromptPolicyRecord }).policy;
            if (refusedRecord !== undefined) promptPolicy = refusedRecord;
            throw error;
          }
          // The record is the run's before a person is asked, so a run stopped for confirmation
          // (exit 8) keeps the deciding answer's model, probability, cut and `borderline`.
          promptPolicy = scope.promptPolicy;
          if (scope.promptPolicy?.borderline)
            scope.promptPolicy = await clearBorderline(ctx, plan, command, scope.promptPolicy);
          promptPolicy = scope.promptPolicy;
          if (promptPolicy?.borderline) await requireUnchanged(options);
        }
        return options.run({
          ...ctx,
          run: { dir: plan.runDir, plan, ...(promptPolicy && { promptPolicy }) },
        });
      });
    } catch (error) {
      outcome = options.toOutcome(error);
    }
    progress.finish();
    // What the agent sends the person before the run's pick, as the pick's form lists it.
    const previews =
      listPreviews(outcome) ||
      (command === "puppet" && modelRuns(command, outcome.fields, plan.runDir, plan.digest).length)
        ? await resultPreviews(command, plan, outcome)
        : {};
    outcome = {
      ...outcome,
      fields: { ...outcome.fields, ...runFields(plan, false), ...previews },
    };
    const finishedAt = new Date().toISOString();
    if (!existsSync(join(plan.runDir, RUN_RECORD_FILE))) {
      const spent = outcome.fields["spentUsd"];
      await writeRunRecord({
        runId,
        runDir: plan.runDir,
        command,
        digest: plan.digest,
        startedAt: state.startedAt,
        finishedAt,
        ok: outcome.exitCode === 0,
        exitCode: outcome.exitCode,
        ...(outcome.error && { error: outcome.error.code }),
        ...(typeof spent === "number" && { spentUsd: spent }),
        ...(promptPolicy && { promptPolicy }),
        ...(existsSync(join(plan.runDir, CONTACT_SHEET_FILE)) && {
          contactSheet: CONTACT_SHEET_FILE,
        }),
      });
      await checkpoint?.(RUN_RECORD_FILE);
    }
    const images = localReads();
    await recordLocalImages(plan.runDir, images);
    if (images.length) await checkpoint?.(RUN_RECORD_FILE);
    if (reconcileCtx !== undefined && reconcile !== undefined) {
      const entries = await reconciled(reconcileCtx, reconcile);
      await recordReconcile(plan.runDir, entries);
      await checkpoint?.(RUN_RECORD_FILE);
      for (const e of entries)
        if (isHeld(e))
          ctx.log(
            `spend hold ${e.holdId}: ${e.why}; paid runs are refused until it is acknowledged`,
          );
    }
    if (confirmation) {
      await recordConfirmation(plan.runDir, confirmation);
      await checkpoint?.(RUN_RECORD_FILE);
    }
    const ok = outcome.exitCode === 0 && !scope.incompleteChecks;
    // A finished run consumes its confirmation: it pays for no further run.
    if (ok && confirmation)
      await bindConfirmation(
        ctx.settings.configDir,
        confirmation.digest,
        confirmation.digest === plan.digest ? "run" : "coveredRun",
        plan.runDir,
        true,
      );
    const finalState: RunState = {
      ...state,
      status: ok ? "finished" : "failed",
      finishedAt,
      exitCode: outcome.exitCode,
      ...(ok && {
        outcome: { exitCode: outcome.exitCode, fields: outcome.fields, human: outcome.human },
      }),
    };
    if (failures.length) outcome.fields["archiveFailures"] = failures;
    await writeState(plan.runDir, finalState);
    const priorFailures = failures.length;
    await checkpoint?.(STATE_FILE);
    if (failures.length) {
      outcome.fields["archiveFailures"] = failures;
      // The terminal upload can itself fail. Persist its result without triggering another upload.
      if (ok && failures.length !== priorFailures) await writeState(plan.runDir, finalState);
      ctx.log(`Run archive incomplete: retry with runs push ${runId}`);
    }
    return outcome;
  } finally {
    lock.release();
  }
}

/**
 * The prompt policy's model check, on the providers and routes of the settings, under the run's
 * cap and the spend ledger of the run's work item; journaled in the run like any other call.
 */
async function promptPolicyCheck(
  ctx: RunContext,
  options: { providerScript?: string; workItem?: string },
  plan: WorkPlan,
  text: readonly PromptPart[],
  record: PromptPolicyRecord,
): Promise<{ record: PromptPolicyRecord; spentUsd: number }> {
  const providers = await providerSet(options.providerScript, ctx);
  const profile = await spendProfileOf(plan);
  const budget = new Budget(
    plan.capUsd,
    ledgerFor(spendLedger(ctx, options.workItem), providers, profile),
  );
  // The whole request's forecast must fit the ledger before its first call, this one.
  budget.check(plan.forecastUsd, `the ${plan.jobs.length > 1 ? "run" : "prompt-policy check"}`);
  const caller = new Caller({
    provider: providers,
    budget,
    routes: providers.routes,
    log: ctx.log,
  });
  const checked = await checkPromptModel(caller, text, record, promptPolicyCutOf(providers));
  // The command's budgets count this spend against the same cap (src/budget.ts), and each counts
  // the run's unanswered ledger spend itself.
  return { record: checked, spentUsd: budget.spentUsd - budget.unansweredUsd };
}

/**
 * The caps the run confirmed, for its reconcile to judge a looked-up cost against: the plan's cap
 * (a `--cap` included) and the ledger's limits as the work item and target profile lower them.
 * A profile that cannot be read throws: the caps are unknown, so the run stops before paid work.
 */
async function runCaps(
  ctx: RunContext,
  options: { workItem?: string },
  plan: WorkPlan,
): Promise<RunCaps> {
  const profile = await spendProfileOf(plan);
  return {
    runUsd: plan.capUsd,
    limits: spendLedger(ctx, options.workItem).forProfile(profile).limitsOf(),
  };
}

/** The settings and the providers they make, for reconciling; makes no call. */
async function reconcileContext(
  ctx: RunContext,
  providerScript: string | undefined,
): Promise<ReconcileContext> {
  const script = providerScript !== undefined ? await loadScript(providerScript, ctx) : undefined;
  const providers = createProviders(ctx.settings, {
    ...(ctx.env && { env: ctx.env }),
    ...(script && { script }),
    ...(ctx.extensions && { adapters: ctx.extensions.adapters }),
  });
  return { settings: ctx.settings, providers };
}

/** The run's reconcile; an error reconciling never changes how the run ended. */
async function reconciled(rctx: ReconcileContext, run: RunReconcile): Promise<ReconcileEntry[]> {
  try {
    return await finishRunReconcile(rctx, run);
  } catch (error) {
    return run.providers.map((provider) => ({
      provider,
      status: "failed" as const,
      runId: run.runId,
      note: (error as Error).message,
    }));
  }
}

/**
 * Progress for a connected client: one update when the run starts, one per call answered, and
 * one for each job that had none by the end, so every job is reported at least once.
 */
function progressReporter(plan: WorkPlan, ctx: RunContext) {
  const send = ctx.progress;
  const total = plan.jobs.reduce((sum, job) => sum + job.count, 0);
  const reported = new Set<string>();
  let answered = 0;
  send?.({ progress: 0, total, message: `run ${runIdOfDir(plan.runDir)}: ${total} call(s)` });
  return {
    onCall: send
      ? (call: { operation: string; reused: boolean }) => {
          answered++;
          reported.add(call.operation);
          send({
            progress: Math.min(answered, total),
            total,
            message: `${call.operation}${call.reused ? " (journal)" : ""}: ${answered} of ${total}`,
          });
        }
      : undefined,
    finish() {
      if (!send) return;
      for (const job of plan.jobs) {
        if (reported.has(job.operation)) continue;
        reported.add(job.operation);
        send({ progress: total, total, message: `${job.operation}: done` });
      }
    },
  };
}
