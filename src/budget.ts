import { AsyncLocalStorage } from "node:async_hooks";
import { InputError } from "./errors.ts";
import { currentRunScope, type Journal } from "./runs/journal.ts";
import type {
  CreditSpend,
  CreditUse,
  Hold,
  ProjectSpend,
  ReserveMeta,
  SpendLedger,
} from "./spend.ts";

/** Adds one metered call settled at `usd` to `sums`, kept sorted by provider, priced first. */
export function addCredits(
  sums: CreditSpend[],
  provider: string,
  usd: number,
  use: CreditUse,
): void {
  let sum = sums.find((s) => s.provider === provider && s.estimated === use.estimated);
  if (sum === undefined) {
    sum = { provider, credits: 0, usd: 0, estimated: use.estimated };
    sums.push(sum);
    sums.sort((a, b) =>
      a.provider !== b.provider
        ? a.provider < b.provider
          ? -1
          : 1
        : Number(a.estimated) - Number(b.estimated),
    );
  }
  sum.usd += usd;
  if (use.credits === null) sum.uncounted = (sum.uncounted ?? 0) + 1;
  else sum.credits += use.credits;
}

/**
 * Bounded spend: every provider call reserves against the run's cap first and is refused if it
 * would exceed it. With a spend ledger, the call is also reserved against the cross-run limits
 * (src/spend.ts) and refused when it would cross one.
 */

export class BudgetExceededError extends Error {
  readonly capUsd: number;
  readonly requestedUsd: number;
  /** What the run had used of the cap: spent, reserved and, on a resume, what its journal holds. */
  readonly usedUsd: number;
  /** The target's total against its profile's `spend.projectLimitUsd`, when one applies. */
  project?: ProjectSpend;
  /**
   * `resumed`: the run's journal holds paid calls or submitted jobs, which only this request's run
   * collects without paying again; the message says so, since a higher cap is another request.
   */
  constructor(
    capUsd: number,
    committedUsd: number,
    requestedUsd: number,
    what: string,
    resumed = false,
  ) {
    super(
      `refused: ${what} needs $${requestedUsd.toFixed(4)} but only $${(capUsd - committedUsd).toFixed(4)} of the $${capUsd.toFixed(2)} cap remains` +
        (resumed
          ? `: the run has used $${committedUsd.toFixed(4)}, its journaled calls and submitted jobs (collected without paying again) and its earlier attempts' failed calls included. A higher cap is another request, whose new run would pay for those calls again`
          : ""),
    );
    this.name = "BudgetExceededError";
    this.capUsd = capUsd;
    this.requestedUsd = requestedUsd;
    this.usedUsd = committedUsd;
  }
}

/**
 * An adapter's estimate of a call above its route's estimate, the most one call may cost: refused
 * before any spend, naming the route to re-price. Exit 3 `cap_refused`.
 */
export class EstimateAboveCeilingError extends BudgetExceededError {
  readonly route: string;
  constructor(route: string, operation: string, estimateUsd: number, ceilingUsd: number) {
    super(ceilingUsd, 0, estimateUsd, `the ${operation} call`);
    this.name = "EstimateAboveCeilingError";
    this.route = route;
    const estimate = `$${estimateUsd.toFixed(4)}`;
    this.message = `refused: the provider estimates the ${operation} call at ${estimate}, above the $${ceilingUsd.toFixed(4)} estimatedCostUsd of route ${route}, the most one call may cost; re-price the route: a person sets routes.${operation}.estimatedCostUsd in the developer settings to at least ${estimate}`;
  }
}

/** The route estimate a paid call's settle is held against (`Budget.settle`). */
export interface SettleCeiling {
  /** The route's estimate: the most one call may cost. */
  ceilingUsd: number;
  /** The provider's settings id. */
  provider: string;
  /** The call's route, `<providerId>:<operation>:<model>`. */
  route: string;
}

export interface Reservation {
  readonly amountUsd: number;
  settled: boolean;
  /** The reservation's id in the spend ledger, when the budget has one. */
  readonly ledgerId?: string;
}

interface Slot {
  amountUsd: number;
  provider: string;
  ledgerId?: string;
  /** Only paid slots name a ledger route. */
  route?: string;
}

interface Group {
  slots: Slot[];
  what: string;
  admitted: boolean;
}

export class Budget {
  private readonly group = new AsyncLocalStorage<Group>();
  private pendingReplay = 0;
  readonly capUsd: number;
  readonly ledger: SpendLedger | undefined;
  private spent = 0;
  private reserved = 0;
  private readonly creditSpend: CreditSpend[] = [];

  /**
   * What the run's paid calls the journal does not answer cost in the ledger when this budget was
   * made: failed calls (settled at their estimate) and calls an interrupted attempt never settled.
   */
  readonly unansweredUsd: number;

  constructor(capUsd: number, ledger?: SpendLedger) {
    if (!(capUsd >= 0)) throw new InputError(`invalid cost cap: ${capUsd}`);
    this.capUsd = capUsd;
    this.ledger = ledger;
    const run = currentRunScope();
    // One run, one cap: what the executor's own calls spent before the command (the prompt
    // policy's model check) counts against every budget the command makes in the run, and so
    // does what earlier attempts' calls that never reached the journal were charged.
    this.unansweredUsd =
      ledger !== undefined && run?.journal !== undefined ? unansweredSpend(ledger, run.journal) : 0;
    this.spent = (run?.priorSpentUsd ?? 0) + this.unansweredUsd;
  }

  get spentUsd(): number {
    return this.spent;
  }

  get reservedUsd(): number {
    return this.reserved;
  }

  /**
   * The run-level check before any call: throws `BudgetExceededError` when the whole forecast does
   * not fit the cap beside what is spent and reserved, or would cross a ledger limit. Records nothing.
   * Inside a resumed run, the calls its journal already holds (answered, or submitted jobs it
   * adopts) are collected without a new reservation and are in the ledger already: they count as
   * used, and the forecast asks the cap and the ledger only for the calls the journal lacks.
   */
  check(amountUsd: number, what: string): void {
    const run = currentRunScope();
    // The executor's own journaled calls are not answered from the journal by this budget's calls.
    const journaled = Math.max(0, (run?.journal?.spentUsd() ?? 0) - (run?.priorSpentUsd ?? 0));
    // A job an earlier attempt reserved is adopted, not reserved again: it is in the ledger already.
    const adopted = (run?.journal?.openJobs() ?? []).reduce((sum, j) => sum + j.reservedUsd, 0);
    const held = Math.min(amountUsd, journaled + adopted);
    this.fitCap(amountUsd - held, what, held, held > 0 || this.unansweredUsd > 0);
    this.ledger?.check(Math.max(0, amountUsd - journaled - adopted), what);
  }

  /** Protect paid answers and jobs still to be collected by sibling figures. */
  protectReplay(): void {
    const journal = currentRunScope()?.journal;
    if (!journal) return;
    const jobs = journal.openJobs().reduce((total, job) => total + job.reservedUsd, 0);
    this.pendingReplay = Math.max(0, journal.spentUsd() + jobs - (this.spent - this.unansweredUsd));
  }

  /** Replay the sequential prefix for free. Reserve all remaining slots at the first new call. */
  async withGroup(
    calls: readonly Slot[],
    what: string,
    work: () => Promise<void>,
  ): Promise<BudgetExceededError | undefined> {
    const group: Group = { slots: calls.map((c) => ({ ...c })), what, admitted: false };
    try {
      await this.group.run(group, work);
      return undefined;
    } catch (error) {
      // A retry refusal after dispatch is a failed attempt, not a skipped group.
      if (!group.admitted && error instanceof BudgetExceededError) return error;
      throw error;
    } finally {
      if (group.admitted)
        for (const slot of group.slots) this.settle({ ...slot, settled: false }, 0);
    }
  }

  private admit(group: Group): void {
    const total = group.slots.reduce((sum, c) => sum + c.amountUsd, 0);
    this.fitCap(total, group.what);
    const owner = currentRunScope()?.slotOwner;
    const paid = group.slots.flatMap(({ amountUsd, provider, route }) =>
      route === undefined
        ? []
        : [{ amountUsd, provider, route, ...(owner && { slotOwner: owner }) }],
    );
    const ids = this.ledger?.reserveGroup(paid, group.what) ?? [];
    for (const slot of group.slots) {
      const id = slot.route === undefined ? undefined : ids.shift();
      if (id !== undefined) slot.ledgerId = id;
    }
    this.reserved += total;
    group.admitted = true;
  }

  /** An answered call or an adopted job needs no new reservation. */
  reuseSlot(provider: string, ceilingUsd: number): void {
    const group = this.group.getStore();
    if (!group) return;
    const index = group.slots.findIndex(
      (s) => s.provider === provider && ceilingUsd <= s.amountUsd + 1e-9,
    );
    if (index < 0) throw new InputError("No reserved slot for replay");
    const slot = group.slots.splice(index, 1)[0]!;
    if (group.admitted) this.settle({ ...slot, settled: false }, 0);
  }

  /**
   * Throws `BudgetExceededError` when the amount does not fit beside what is spent and reserved,
   * or would cross a ledger limit. Only a paid call names its `route`, and only a call with a
   * route is reserved in the ledger; a scripted call reserves against the run's cap alone. `meta`
   * names the provider, run and call in the ledger's reservation.
   */
  reserve(
    amountUsd: number,
    what = "the call",
    route?: string,
    meta?: ReserveMeta,
    retry = false,
  ): Reservation {
    // Additional attempts need fresh money and cannot take a later call's slot.
    const group = this.group.getStore();
    if (group && !retry) {
      const { slots } = group;
      const index = slots.findIndex(
        (s) =>
          s.route === route &&
          s.provider === meta?.provider &&
          (meta.ceilingUsd ?? amountUsd) <= s.amountUsd + 1e-9,
      );
      if (index < 0) throw new InputError(`No reserved slot for ${what}`);
      if (!group.admitted) this.admit(group);
      // A previous call may have settled above its ceiling since the group was admitted.
      this.fitCap(0, what);
      const slot = slots[index]!;
      if (slot.ledgerId && meta?.runId && meta.callKey)
        this.ledger?.claim(slot.ledgerId, meta.runId, meta.callKey);
      slots.splice(index, 1);
      this.reserved += amountUsd - slot.amountUsd;
      return {
        amountUsd,
        settled: false,
        ...(slot.ledgerId !== undefined && { ledgerId: slot.ledgerId }),
      };
    }
    this.fitCap(amountUsd, what);
    const ledgerId =
      route === undefined ? undefined : this.ledger?.reserve(amountUsd, what, route, meta);
    this.reserved += amountUsd;
    return { amountUsd, settled: false, ...(ledgerId !== undefined && { ledgerId }) };
  }

  /**
   * Takes over the open reservation an earlier attempt of the run made for a job it submitted
   * (src/runs/journal.ts `JobEntry`). Nothing is added to the ledger, and no cap or limit is
   * checked: the money was committed when it was reserved, and collecting the job spends no more.
   */
  adopt(amountUsd: number, ledgerId?: string): Reservation {
    this.pendingReplay = Math.max(0, this.pendingReplay - amountUsd);
    this.reserved += amountUsd;
    return { amountUsd, settled: false, ...(ledgerId !== undefined && { ledgerId }) };
  }

  /**
   * Releases the reservation and records what was actually spent, with the provider's request ID
   * for the call when it gave one. With a `ceiling`, a ledger reservation that settles above the
   * route's estimate is recorded and counted against the caps. With a `ceiling` (a paid call), the
   * settle appends a spend hold, and returns it, when it takes the settled spend past a confirmed
   * cap the spend was within before it (the run's, or a ledger limit); open reservations
   * are not spend. An overshoot within the caps settles with no hold.
   */
  settle(
    reservation: Reservation,
    actualUsd: number,
    options: {
      requestId?: string | undefined;
      ceiling?: SettleCeiling | undefined;
      credits?: CreditUse | undefined;
    } = {},
  ): Hold | undefined {
    const { requestId, ceiling, credits } = options;
    if (reservation.settled) throw new Error("reservation already settled");
    reservation.settled = true;
    this.reserved -= reservation.amountUsd;
    this.spent += actualUsd;
    if (credits !== undefined && ceiling !== undefined)
      addCredits(this.creditSpend, ceiling.provider, actualUsd, credits);
    if (reservation.ledgerId === undefined || this.ledger === undefined) return undefined;
    this.ledger.settle(reservation.ledgerId, actualUsd, {
      requestId,
      credits,
    });
    if (ceiling === undefined) return undefined;
    // Every paid settle is checked, one at or under its estimate too: calls settling in any order
    // after an overshoot elsewhere can be the one that takes the spend past a cap.
    const broken = this.ledger.brokenCap(this.spent, this.capUsd, actualUsd);
    if (broken === undefined) return undefined;
    return this.ledger.hold({
      reason: "cap-broken",
      provider: ceiling.provider,
      runId: currentRunScope()?.journal?.runId ?? "",
      how: "settled",
      calls: [{ route: ceiling.route, estimateUsd: ceiling.ceilingUsd, costUsd: actualUsd }],
      broken,
      caps: { runUsd: this.capUsd, limits: this.ledger.limitsOf() },
    });
  }

  /** The credits this run's calls consumed per provider and basis, sorted by provider. */
  credits(): CreditSpend[] {
    return this.creditSpend.map((c) => ({ ...c }));
  }

  /**
   * Counts a metered call answered before this run (the journal) in the run's credits, beside
   * `addPrior`, which counts its USD: it is not settled again.
   */
  addPriorCredits(provider: string, usd: number, use: CreditUse): void {
    addCredits(this.creditSpend, provider, usd, use);
  }

  /** Counts spend made before this run, already in any ledger, against the run's cap. */
  addPrior(amountUsd: number, what: string): void {
    this.pendingReplay = Math.max(0, this.pendingReplay - amountUsd);
    this.fitCap(amountUsd, what);
    this.spent += amountUsd;
  }

  /** `heldUsd`: what the run's journal holds beyond what is spent and reserved, counted as used. */
  private fitCap(amountUsd: number, what: string, heldUsd = 0, resumed = false): void {
    const committed = this.spent + this.reserved + this.pendingReplay + heldUsd;
    // The epsilon absorbs floating-point sums of cent values.
    if (committed + amountUsd > this.capUsd + 1e-9) {
      const error = new BudgetExceededError(this.capUsd, committed, amountUsd, what, resumed);
      const project = this.ledger?.project(amountUsd);
      if (project !== undefined) error.project = project;
      throw error;
    }
  }
}

/**
 * The ledger's spend for the journal's run beyond what the journal answers: per call key, every
 * reservation's cost less the journaled call's recorded cost. A journal hit counts its own cost
 * when it is answered (`Budget.addPrior`), so only failed and interrupted attempts remain. An open
 * job's reservation is left out too: its call adopts it (`Budget.adopt`) when it is collected.
 */
function unansweredSpend(ledger: SpendLedger, journal: Journal): number {
  const byKey = new Map<string, number>();
  const adopted = new Set(journal.openJobs().map((j) => j.reservationId));
  let total = 0;
  for (const call of ledger.runCalls(journal.runId)) {
    if (adopted.has(call.id)) continue;
    if (call.callKey === undefined) total += call.costUsd;
    else byKey.set(call.callKey, (byKey.get(call.callKey) ?? 0) + call.costUsd);
  }
  for (const [key, cost] of byKey) total += Math.max(0, cost - (journal.recordedCostUsd(key) ?? 0));
  return total;
}

/** A `--cap` above the settings' run cap: refused before any spend. Exit 3 `cap_refused`. */
export class CapRefusedError extends BudgetExceededError {
  readonly code = "cap_refused";
  constructor(capUsd: number, ceilingUsd: number) {
    super(ceilingUsd, 0, capUsd, "the run");
    this.name = "CapRefusedError";
    this.message = `refused: --cap $${capUsd.toFixed(2)} is above the $${ceilingUsd.toFixed(2)} run cap in the developer settings (caps.runUsd); only a person raises a cap`;
  }
}

/** Where a run's cap came from: the developer settings, the run options, `--cap`, or a command's own default. */
export type CapSource = "settings" | "runOptions" | "flag" | "command";

/** Where a run's cap came from, as a clause for a cap line; empty when unknown. */
export function capFromClause(source: CapSource | undefined): string {
  switch (source) {
    case "settings":
      return " (caps.runUsd in the developer settings)";
    case "runOptions":
      return " (from the run options' capUsd)";
    case "flag":
      return " (--cap)";
    case "command":
      return " (the command's default)";
    default:
      return "";
  }
}

/**
 * The run's cap and where it came from. It starts at the settings' `caps.runUsd`; `--cap`, the
 * run options' committed `capUsd` and a command's own default may each lower it, never raise it.
 * A `--cap` above the settings' cap is `CapRefusedError`; a committed value at or above the cap
 * is ignored. A command's default applies only when no `--cap` is given.
 */
export function resolveRunCap(input: {
  flag?: number;
  committed?: number;
  settings: { caps: { runUsd: number } };
  commandDefault?: number;
}): { usd: number; source: CapSource } {
  const ceiling = input.settings.caps.runUsd;
  let cap: { usd: number; source: CapSource } = { usd: ceiling, source: "settings" };
  const lower = (usd: number, source: CapSource) => {
    if (usd < cap.usd) cap = { usd, source };
  };
  const { flag, committed } = input;
  if (flag === undefined) {
    if (input.commandDefault !== undefined) lower(input.commandDefault, "command");
  } else {
    if (!(typeof flag === "number" && Number.isFinite(flag) && flag >= 0))
      throw new InputError(`invalid cost cap: ${flag}`);
    if (flag > ceiling + 1e-9) throw new CapRefusedError(flag, ceiling);
    lower(flag, "flag");
  }
  if (committed !== undefined) {
    if (!(typeof committed === "number" && Number.isFinite(committed) && committed >= 0))
      throw new InputError(`invalid committed cost cap: ${committed}`);
    lower(committed, "runOptions");
  }
  return cap;
}

/**
 * The run's cap of a command that takes `--cap`, as the `capUsd` and `capSource` a WorkPlan takes:
 * `--cap` may lower the settings' `caps.runUsd` but never raise it (`CapRefusedError`); without it,
 * the settings' cap or a command's own lower default.
 */
export function runCapParts(
  cap: number | undefined,
  settings: { caps: { runUsd: number } },
  commandDefault?: number,
): { capUsd: number; capSource: CapSource } {
  const { usd, source } = resolveRunCap({
    ...(cap !== undefined && { flag: cap }),
    settings,
    ...(commandDefault !== undefined && { commandDefault }),
  });
  return { capUsd: usd, capSource: source };
}
