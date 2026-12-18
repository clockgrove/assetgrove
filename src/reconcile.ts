/**
 * Reconcile (design section 3): the spend ledger is an estimate, so where a provider reports its
 * own usage to an ordinary key, a run's ledger spend is compared with it when the run ends. The
 * gateway and Tripo can look up each call's cost (billing `reconcile: "lookup"`, method
 * `per-call-cost`, by the request ID the journal holds: the generation ID, the Tripo task ID), so another run on the same key or a credit
 * top-up changes nothing. Other providers record `unavailable`. Only calls whose ledger cost came
 * from the provider (`costSource` "provider") are compared; a call the ledger settled at the
 * route's estimate is settled to the looked-up cost instead, and is on neither side; a looked-up cost
 * above the route's estimate (the reservation's `ceilingUsd`) appends a `cap-broken` hold only when
 * the run's spend then passes a confirmed cap (the run's, the daily or the work item's), as a settle
 * above it at the call does (src/budget.ts, #1192); within the caps it is counted and no more. A gap above
 * max(`reconcile.marginUsd`, `reconcile.marginPct`% of the ledger spend; both default to 0, a
 * person's policy) appends a hold (src/spend.ts), and every paid run is refused until a person
 * acknowledges it. A per-call lookup the provider cannot answer yet is recorded as pending in
 * `<stateDir>/reconcile.jsonl` and retried at the next paid run's start and by `spend reconcile`;
 * one still unanswered `reconcile.pendingMaxAgeHours` (default 24) after the run resolves as
 * `failed`, is marked expired, and `spend status` lists it.
 *
 * The run directory keeps `reconcile-state.json`: the ledger reservations already reconciled. An
 * attempt that stops before its end leaves its reservations unreconciled, so its resume compares
 * that attempt's spend too.
 *
 * Reconciling reads the provider's usage and spends nothing.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runConcurrently } from "./concurrent.ts";
import type { Billing } from "./gateway/provider.ts";
import type { ConfiguredProvider } from "./providers/adapter.ts";
import { CALLS_DIR } from "./runs/journal.ts";
import { RUN_RECORD_FILE } from "./runs/dir.ts";
import type { Settings } from "./settings.ts";
import {
  SpendLedger,
  type LedgerLimits,
  appendHold,
  appendJsonLine,
  assertNoOpenHold,
  readJsonLines,
} from "./spend.ts";

const EPSILON = 1e-9;

export const RECONCILE_FILE = "reconcile.jsonl";
/** In the run directory: what the run's attempts have reconciled, and the open attempt's start. */
export const RUN_RECONCILE_STATE_FILE = "reconcile-state.json";
/** A pending lookup still unanswered this many hours after its run resolves as `failed`, unless `reconcile.pendingMaxAgeHours` says otherwise. */
export const DEFAULT_PENDING_MAX_AGE_HOURS = 24;
export const PENDING_MAX_AGE_MS = DEFAULT_PENDING_MAX_AGE_HOURS * 60 * 60 * 1000;

export type ReconcileStatus = "unavailable" | "reconciled" | "pending" | "held" | "failed";

/** One provider's reconcile in a run record (`run.json` `reconcile`) or a `spend reconcile` result. */
export interface ReconcileEntry {
  provider: string;
  status: ReconcileStatus;
  /** How the provider reports usage; absent when it reports none. */
  method?: "per-call-cost";
  runId?: string;
  ledgerUsd?: number;
  providerUsd?: number;
  gapUsd?: number;
  marginUsd?: number;
  /** The hold appended, when the gap is above the margin. */
  holdId?: string;
  /** The pending lookup's id, while the provider has not reported every call. */
  pendingId?: string;
  /** Paid calls that cannot be looked up (no journaled request ID from the provider). */
  unmatched?: number;
  /** Estimate-sourced calls settled to the provider's looked-up cost instead of compared. */
  settled?: number;
  /** Each estimate-sourced call settled to a different cost: its estimate and what it cost. */
  corrected?: CorrectedCall[];
  /** Why the entry's hold was raised, in plain words (the hold's own `why`). */
  why?: string;
  note?: string;
}

/** An estimate-sourced call reconcile settled to the provider's cost (`ReconcileEntry.corrected`). */
export interface CorrectedCall {
  requestId: string;
  route?: string;
  /** The route's estimate, the most the call was to cost. */
  estimateUsd: number;
  /** What the ledger counted before. */
  ledgerUsd: number;
  /** What the provider says it cost, now in the ledger. */
  costUsd: number;
}

/** The caps a run confirmed: its own and the spend ledger's limits, as the run applied them. */
export interface RunCaps {
  runUsd: number;
  limits?: LedgerLimits;
}

/** What reconciling reads: the settings and the providers they make. */
export interface ReconcileContext {
  settings: Pick<Settings, "stateDir" | "caps" | "reconcile" | "spend">;
  providers: readonly ConfiguredProvider[];
  now?: () => Date;
}

/** One call of a pending lookup: its request ID and what the ledger counts for it. */
interface PendingCall {
  requestId: string;
  ledgerUsd: number;
  /** The ledger reservation; absent in older pending records. */
  id?: string;
  /** Where the ledger's cost came from; absent (older records) counts as the provider's. */
  costSource?: "provider" | "estimate";
  /** The call's route and its estimate, the most it may cost; absent in older pending records. */
  route?: string;
  ceilingUsd?: number;
  /** The work item the reservation counted against; absent when it named none. */
  workItem?: string;
}

interface PendingRecord {
  op: "pending";
  id: string;
  at: string;
  provider: string;
  runId: string;
  calls: PendingCall[];
  unmatched: number;
  /** The caps the run confirmed; absent in older records, which take the settings' caps. */
  caps?: RunCaps;
}

interface ResolvedRecord {
  op: "resolved";
  id: string;
  at: string;
  status: ReconcileStatus;
  holdId?: string;
  /** The lookup went unanswered past `reconcile.pendingMaxAgeHours`. */
  expired?: true;
}

/** What a run took at its start for reconciling at its end. */
export interface RunReconcile {
  runId: string;
  runDir: string;
  /** The paid providers the plan names, by settings id. */
  providers: string[];
  /** The caps the run confirmed; without them, the settings' caps. */
  caps?: RunCaps;
}

interface RunReconcileState {
  /** Ledger reservation ids an earlier attempt's end already reconciled. */
  reconciled: string[];
}

function readRunState(runDir: string): RunReconcileState {
  try {
    const raw = JSON.parse(readFileSync(join(runDir, RUN_RECONCILE_STATE_FILE), "utf8")) as {
      reconciled?: unknown;
    };
    const reconciled = Array.isArray(raw.reconciled)
      ? raw.reconciled.filter((v): v is string => typeof v === "string")
      : [];
    return { reconciled };
  } catch {
    return { reconciled: [] };
  }
}

function writeRunState(runDir: string, state: RunReconcileState): void {
  writeFileSync(join(runDir, RUN_RECONCILE_STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
}

function reconcilePath(stateDir: string): string {
  return join(stateDir, RECONCILE_FILE);
}

function nowOf(ctx: ReconcileContext): Date {
  return ctx.now?.() ?? new Date();
}

function billingOfId(ctx: ReconcileContext, id: string): Billing | undefined {
  return ctx.providers.find((c) => c.id === id)?.provider.billing;
}

/** The margin a gap must pass: max(marginUsd, marginPct% of the ledger spend); both default to 0. */
export function marginFor(settings: Pick<Settings, "reconcile">, ledgerUsd: number): number {
  const usd = settings.reconcile.marginUsd ?? 0;
  const pct = settings.reconcile.marginPct ?? 0;
  return Math.max(usd, (pct / 100) * Math.abs(ledgerUsd));
}

/** Compares the two sides and appends a hold when the gap passes the margin. */
function compare(
  ctx: ReconcileContext,
  base: Pick<ReconcileEntry, "provider" | "method" | "unmatched" | "note" | "holdId" | "why"> & {
    runId: string;
  },
  ledgerUsd: number,
  providerUsd: number,
): ReconcileEntry {
  const gapUsd = Math.abs(providerUsd - ledgerUsd);
  const marginUsd = marginFor(ctx.settings, ledgerUsd);
  const entry: ReconcileEntry = {
    ...base,
    status: "reconciled",
    ledgerUsd,
    providerUsd,
    gapUsd,
    marginUsd,
  };
  if (gapUsd <= marginUsd + EPSILON) return entry;
  const hold = appendHold(
    ctx.settings.stateDir,
    {
      provider: base.provider,
      runId: base.runId,
      ledgerUsd,
      providerUsd,
      gapUsd,
      why: `the provider's usage is $${providerUsd.toFixed(4)} and the ledger's $${ledgerUsd.toFixed(4)}, a gap of $${gapUsd.toFixed(4)}, above the $${marginUsd.toFixed(4)} reconcile margin`,
    },
    nowOf(ctx),
  );
  return {
    ...entry,
    status: "held",
    holdId: hold.id,
    ...(hold.why !== undefined && { why: hold.why }),
  };
}

/**
 * The start of a paid run: retries every pending lookup, refuses the run while a hold is not
 * acknowledged (`SpendHoldError`, exit 3 `spend_hold`).
 */
export async function startRunReconcile(
  ctx: ReconcileContext,
  run: { runId: string; runDir: string; providers: readonly string[]; caps?: RunCaps },
): Promise<RunReconcile> {
  await retryPending(ctx);
  assertNoOpenHold(ctx.settings);
  return runReconcileOf(ctx, run);
}

/**
 * The reconcile of a paid run, with no hold check: a run let in past a spend hold to collect its
 * submitted jobs still compares what it settled with the provider when it ends.
 */
export function runReconcileOf(
  ctx: ReconcileContext,
  run: { runId: string; runDir: string; providers: readonly string[]; caps?: RunCaps },
): RunReconcile {
  const providers = [...new Set(run.providers)].filter(
    (id) => id !== "" && billingOfId(ctx, id)?.paid === true,
  );
  return {
    runId: run.runId,
    runDir: run.runDir,
    providers,
    ...(run.caps !== undefined && { caps: run.caps }),
  };
}

/** The request ID the journal holds for a call, when the provider gave it, and its cost source. */
function journaledCall(
  runDir: string,
  callKey: string | undefined,
): { requestId: string; costSource: "provider" | "estimate" } | undefined {
  if (callKey === undefined) return undefined;
  const path = join(runDir, CALLS_DIR, `${callKey}.json`);
  if (!existsSync(path)) return undefined;
  try {
    const entry = JSON.parse(readFileSync(path, "utf8")) as {
      record?: { requestId?: unknown; requestIdSource?: unknown; costSource?: unknown };
    };
    const id = entry.record?.requestId;
    if (typeof id !== "string" || entry.record?.requestIdSource === "local") return undefined;
    return {
      requestId: id,
      costSource: entry.record?.costSource === "estimate" ? "estimate" : "provider",
    };
  } catch {
    return undefined;
  }
}

/** The end of a paid run: one entry per paid provider the plan names. */
export async function finishRunReconcile(
  ctx: ReconcileContext,
  run: RunReconcile,
): Promise<ReconcileEntry[]> {
  const ledger = SpendLedger.fromSettings(ctx.settings, { env: {} });
  const state = readRunState(run.runDir);
  const done = new Set(state.reconciled);
  // Every reservation of the run no earlier attempt's end reconciled: an interrupted attempt's too.
  const calls = ledger.runCalls(run.runId).filter((c) => !done.has(c.id));
  const entries: ReconcileEntry[] = [];
  for (const provider of run.providers) {
    const billing = billingOfId(ctx, provider);
    const mine = calls.filter((c) => c.provider === provider);
    const ledgerUsd = mine.reduce((sum, c) => sum + c.costUsd, 0);
    try {
      if (billing === undefined || billing.reconcile === "unavailable") {
        entries.push({ provider, status: "unavailable", runId: run.runId, ledgerUsd });
      } else if (billing.callCost === undefined) {
        entries.push({
          provider,
          status: "unavailable",
          runId: run.runId,
          ledgerUsd,
          note: "the provider gives no per-call cost reading",
        });
      } else {
        const lookups: PendingCall[] = [];
        const seen = new Set<string>();
        let unmatched = 0;
        // The journal holds one request ID per call key: a reservation an interrupted attempt made
        // for a call a later attempt paid again has no request ID of its own.
        for (const call of mine.toReversed()) {
          // A failed call journals nothing: the ID it settled under is looked up instead, and its
          // cost settled to the provider's, as an estimate's is.
          const logged = journaledCall(run.runDir, call.callKey);
          const journaled =
            call.requestId !== undefined && logged?.requestId !== call.requestId
              ? { requestId: call.requestId, costSource: "estimate" as const }
              : logged;
          if (journaled === undefined || seen.has(journaled.requestId)) unmatched++;
          else {
            seen.add(journaled.requestId);
            lookups.unshift({
              requestId: journaled.requestId,
              ledgerUsd: call.costUsd,
              id: call.id,
              costSource: journaled.costSource,
              route: call.route,
              ceilingUsd: call.ceilingUsd,
              ...(call.workItem !== undefined && { workItem: call.workItem }),
            });
          }
        }
        entries.push(
          await perCall(ctx, provider, run.runId, billing, lookups, unmatched, undefined, run.caps),
        );
      }
    } catch (error) {
      entries.push({
        provider,
        status: "failed",
        runId: run.runId,
        ledgerUsd,
        note: (error as Error).message,
      });
    }
  }
  writeRunState(run.runDir, {
    reconciled: [...state.reconciled, ...calls.map((c) => c.id)],
  });
  return entries;
}

/**
 * Looks up each call's cost; with every one reported, compares, else records the lookup as
 * pending. A call the provider can never look up (null) joins the unmatched ones. A run none of
 * whose paid calls could be looked up records `failed`: nothing was compared. A retry stops at the
 * first call still unreported, so a pending lookup costs one provider call per retry while it waits.
 */
async function perCall(
  ctx: ReconcileContext,
  provider: string,
  runId: string,
  billing: Billing,
  lookups: PendingCall[],
  unmatchedBefore: number,
  pending?: PendingRecord,
  runCaps?: RunCaps,
): Promise<ReconcileEntry> {
  const caps = pending?.caps ?? runCaps;
  const pendingId = pending?.id;
  const retry = pendingId !== undefined;
  let unmatched = unmatchedBefore;
  let ledgerUsd = 0;
  let providerUsd = 0;
  let settled = 0;
  const ledger = SpendLedger.fromSettings(ctx.settings, { env: {} });
  const waiting: PendingCall[] = [];
  const looked: PendingCall[] = [];
  // The calls this pass settled, so a retry's updated pending record carries their settled cost.
  const settledNow = new Map<PendingCall, PendingCall>();
  // The estimate-sourced calls this pass settled to a different cost.
  const corrected: CorrectedCall[] = [];
  const correctedWorkItems: (string | undefined)[] = [];
  const firstPass = retry
    ? undefined
    : await runConcurrently(lookups.map((call) => () => billing.callCost!(call.requestId)));
  for (const [index, call] of lookups.entries()) {
    const cost = firstPass ? firstPass[index] : await billing.callCost!(call.requestId);
    if (cost === null) {
      unmatched++;
      continue;
    }
    if (cost === undefined) {
      looked.push(call);
      waiting.push(call);
      if (retry) break;
      continue;
    }
    if (call.costSource === "estimate" && call.id !== undefined) {
      if (Math.abs(call.ledgerUsd - cost) > EPSILON) {
        ledger.settle(call.id, cost, call.requestId);
        corrected.push({
          requestId: call.requestId,
          ...(call.route !== undefined && { route: call.route }),
          estimateUsd: call.ceilingUsd ?? call.ledgerUsd,
          ledgerUsd: call.ledgerUsd,
          costUsd: cost,
        });
        correctedWorkItems.push(call.workItem);
      }
      settled++;
      // The pending record keeps the settled cost, so a retry finds nothing left to settle.
      const after = { ...call, ledgerUsd: cost };
      if (Math.abs(call.ledgerUsd - cost) > EPSILON) settledNow.set(call, after);
      looked.push(after);
      continue;
    }
    looked.push(call);
    ledgerUsd += call.ledgerUsd;
    providerUsd += cost;
  }
  // Every correction this pass could make is in the ledger before any cap is judged, so the order
  // the provider answered in cannot raise a hold the run's actual spend does not call for (#1192).
  const capHold = capBroken(ctx, provider, runId, ledger, corrected, correctedWorkItems, caps);
  const base = {
    provider,
    method: "per-call-cost" as const,
    runId,
    ...(unmatched > 0 && { unmatched }),
    ...(settled > 0 && { settled }),
    ...(corrected.length > 0 && { corrected }),
    // A looked-up cost that broke a confirmed cap held the next paid runs: the entry names the hold.
    ...(capHold !== undefined && { holdId: capHold.id, why: capHold.why }),
  };
  if (waiting.length > 0) {
    const id = pendingId ?? randomBytes(8).toString("hex");
    if (pendingId === undefined) {
      const record: PendingRecord = {
        op: "pending",
        id,
        at: nowOf(ctx).toISOString(),
        provider,
        runId,
        calls: looked,
        unmatched,
        ...(caps !== undefined && { caps }),
      };
      appendJsonLine(reconcilePath(ctx.settings.stateDir), record, "reconcile record");
    } else if (settledNow.size > 0 && pending !== undefined) {
      // A retry that settled an estimate rewrites the lookup (same id and age), so the next retry
      // finds that call's ledger cost equal to the provider's and settles it no second time.
      const record: PendingRecord = {
        ...pending,
        calls: lookups.map((c) => settledNow.get(c) ?? c),
      };
      appendJsonLine(reconcilePath(ctx.settings.stateDir), record, "reconcile record");
    }
    return {
      ...base,
      status: "pending",
      ledgerUsd: looked.reduce((sum, c) => sum + c.ledgerUsd, 0),
      pendingId: id,
      note: retry
        ? "a call cost is not reported yet"
        : `${waiting.length} of ${looked.length} call cost(s) not reported yet`,
    };
  }
  if (looked.length === 0 && unmatched > 0)
    return {
      ...base,
      status: "failed",
      note: `none of the ${unmatched} paid call(s) could be looked up with the provider; nothing was compared`,
    };
  const notes = [
    ...(unmatched > 0
      ? [`${unmatched} paid call(s) could not be looked up and are left out of both sides`]
      : []),
    ...(settled > 0 ? [`${settled} estimate-sourced call(s) settled to the provider's cost`] : []),
  ];
  const over = corrected.filter((c) => c.costUsd > c.estimateUsd + EPSILON).length;
  if (over > 0)
    notes.push(
      `${over} call(s) cost more than their route's estimate${capHold === undefined ? ", within the confirmed caps" : `: spend hold ${capHold.id}`}`,
    );
  const entry = compare(
    ctx,
    {
      ...base,
      ...(notes.length > 0 && { note: notes.join("; ") }),
    },
    ledgerUsd,
    providerUsd,
  );
  if (capHold === undefined) return entry;
  if (entry.status === "held")
    return {
      ...entry,
      why: [capHold.why, entry.why].filter((w) => w !== undefined).join("; and "),
    };
  return { ...entry, status: "held", holdId: capHold.id, why: capHold.why };
}

/**
 * The hold for corrections that took the run's settled spend past a confirmed cap it was within
 * before them: the run's cap, else a ledger limit, as the run confirmed them (`caps`; the
 * settings' caps for a record made without them). Undefined when no cap is newly broken.
 */
function capBroken(
  ctx: ReconcileContext,
  provider: string,
  runId: string,
  ledger: SpendLedger,
  corrected: CorrectedCall[],
  workItems: (string | undefined)[],
  caps: RunCaps | undefined,
): { id: string; why: string } | undefined {
  const addedUsd = corrected.reduce((sum, c) => sum + c.costUsd - c.ledgerUsd, 0);
  if (addedUsd <= EPSILON) return undefined;
  const workItem = workItems.find((w) => w !== undefined);
  const limits =
    caps?.limits !== undefined
      ? SpendLedger.withLimits(ctx.settings, caps.limits)
      : SpendLedger.fromSettings(ctx.settings, {
          env: {},
          ...(workItem !== undefined && { workItem }),
        });
  const runSpentUsd = ledger.runCalls(runId).reduce((sum, c) => sum + c.costUsd, 0);
  const broken = limits.brokenCap(runSpentUsd, caps?.runUsd ?? ctx.settings.caps.runUsd, addedUsd);
  if (broken === undefined) return undefined;
  const usd = (n: number) => `$${n.toFixed(4)}`;
  const raised = corrected.filter((c) => c.costUsd > c.ledgerUsd + EPSILON);
  const estimateUsd = raised.reduce((sum, c) => sum + c.estimateUsd, 0);
  const costUsd = raised.reduce((sum, c) => sum + c.costUsd, 0);
  const one = raised.length === 1 ? raised[0] : undefined;
  const what =
    one === undefined
      ? `${raised.length} calls were found to cost ${usd(costUsd)} together, against ${usd(estimateUsd)} estimated`
      : `${one.route === undefined ? "a call" : `a call on route ${one.route}`} was found to cost ${usd(one.costUsd)}, ${one.costUsd > one.estimateUsd + EPSILON ? "above" : "within"} its ${usd(one.estimateUsd)} estimate`;
  const why = `${what}, and ${broken.says}`;
  const routes = [...new Set(raised.map((c) => c.route))];
  const route = routes.length === 1 ? routes[0] : undefined;
  const hold = appendHold(
    ctx.settings.stateDir,
    {
      provider,
      runId,
      ledgerUsd: estimateUsd,
      providerUsd: costUsd,
      gapUsd: costUsd - estimateUsd,
      reason: "cap-broken",
      ...(route !== undefined && { route }),
      cap: broken.cap,
      capUsd: broken.capUsd,
      spentUsd: broken.spentUsd,
      why,
    },
    nowOf(ctx),
  );
  return { id: hold.id, why };
}

/**
 * The pending lookups not yet resolved, oldest first. A retry that settled an estimate appends the
 * lookup again under its id; the last record of an id is the one that holds.
 */
export function pendingLookups(stateDir: string): PendingRecord[] {
  const values = readJsonLines(reconcilePath(stateDir), "reconcile record") as Array<
    PendingRecord | ResolvedRecord
  >;
  const resolved = new Set(values.filter((v) => v.op === "resolved").map((v) => v.id));
  const latest = new Map<string, PendingRecord>();
  for (const v of values)
    if (
      v.op === "pending" &&
      typeof v.id === "string" &&
      typeof v.provider === "string" &&
      typeof v.runId === "string" &&
      Array.isArray(v.calls) &&
      !resolved.has(v.id)
    )
      latest.set(v.id, v);
  return [...latest.values()];
}

/** An expired lookup: the provider never reported its calls in time, so nothing was compared. */
export interface ExpiredLookup {
  id: string;
  provider: string;
  runId: string;
  at: string;
  resolvedAt: string;
}

/** The lookups that expired unanswered, oldest first. */
export function expiredLookups(stateDir: string): ExpiredLookup[] {
  const values = readJsonLines(reconcilePath(stateDir), "reconcile record") as Array<
    PendingRecord | ResolvedRecord
  >;
  const out: ExpiredLookup[] = [];
  for (const r of values) {
    if (r.op !== "resolved" || r.expired !== true) continue;
    const p = values.find((v): v is PendingRecord => v.op === "pending" && v.id === r.id);
    if (p === undefined) continue;
    out.push({ id: r.id, provider: p.provider, runId: p.runId, at: p.at, resolvedAt: r.at });
  }
  return out;
}

/**
 * Retries every pending lookup: one whose calls are all reported now is compared (and may append a
 * hold) and marked resolved; one whose provider is no longer configured or still has a call to
 * report stays pending, until `reconcile.pendingMaxAgeHours` after its run, when it resolves as
 * `failed`.
 */
export async function retryPending(ctx: ReconcileContext): Promise<ReconcileEntry[]> {
  const results: ReconcileEntry[] = [];
  for (const pending of pendingLookups(ctx.settings.stateDir)) {
    const billing = billingOfId(ctx, pending.provider);
    if (billing?.callCost === undefined) {
      results.push({
        provider: pending.provider,
        status: "pending",
        method: "per-call-cost",
        runId: pending.runId,
        pendingId: pending.id,
        note: `provider "${pending.provider}" is not configured with a per-call cost reading`,
      });
      continue;
    }
    let entry: ReconcileEntry;
    try {
      entry = await perCall(
        ctx,
        pending.provider,
        pending.runId,
        billing,
        pending.calls,
        typeof pending.unmatched === "number" ? pending.unmatched : 0,
        pending,
      );
    } catch (error) {
      entry = {
        provider: pending.provider,
        status: "pending",
        method: "per-call-cost",
        runId: pending.runId,
        pendingId: pending.id,
        note: (error as Error).message,
      };
    }
    const age = nowOf(ctx).getTime() - Date.parse(pending.at);
    const maxHours = ctx.settings.reconcile.pendingMaxAgeHours ?? DEFAULT_PENDING_MAX_AGE_HOURS;
    const expired = entry.status === "pending" && age > maxHours * 60 * 60 * 1000;
    if (expired)
      entry = {
        ...entry,
        status: "failed",
        note: `the provider has not reported every call cost within ${maxHours} hour(s); nothing was compared: ${entry.note ?? ""}`.trim(),
      };
    if (entry.status !== "pending") {
      const resolved: ResolvedRecord = {
        op: "resolved",
        id: pending.id,
        at: nowOf(ctx).toISOString(),
        status: entry.status,
        ...(entry.holdId !== undefined && { holdId: entry.holdId }),
        ...(expired && { expired: true as const }),
      };
      appendJsonLine(reconcilePath(ctx.settings.stateDir), resolved, "reconcile record");
      entry = { ...entry, pendingId: pending.id };
    }
    results.push(entry);
  }
  return results;
}

/** Adds the run's reconcile entries to its `run.json`, whoever wrote it. */
export async function recordReconcile(runDir: string, entries: ReconcileEntry[]): Promise<void> {
  const path = join(runDir, RUN_RECORD_FILE);
  let record: Record<string, unknown> = {};
  try {
    record = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    // No record, or an unreadable one: the reconcile entries alone are written.
  }
  await writeFile(path, `${JSON.stringify({ ...record, reconcile: entries }, null, 2)}\n`);
}
