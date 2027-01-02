import { randomBytes, randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { BudgetExceededError, addCredits } from "./budget.ts";
import { WORK_ITEM_ENV, workItemEnv, type Env } from "./env.ts";
import { InputError } from "./errors.ts";
import type { GenerationProvider } from "./gateway/provider.ts";
import { assertLimitsDeclared, billingParts } from "./limits.ts";
import type { Settings } from "./settings.ts";
import type { TargetProfile } from "./types.ts";

/**
 * Provider spend across runs. A run's `Budget` caps that run alone; this ledger caps what every
 * run with the same developer settings spends together: a daily cap over the last 24 hours, and a
 * cap per work item (an Objective, a campaign or a session label). Both come from the settings'
 * `caps`; a target profile's `spend` may lower them, never raise them. A target profile may also
 * set `spend.projectLimitUsd`, a cap on all that the ledger records for its target (the profile's
 * file): every reservation made under a profile records that target.
 *
 * The ledger is an append-only JSON Lines file, `<stateDir>/spend.jsonl`. Every paid call appends
 * a reservation of its estimate before it is made and a settlement with its actual cost after. A
 * reservation is checked against the entries before it in the file, so concurrent runs are
 * ordered by their appends and can never both fit into the same remaining spend; a reservation
 * that does not fit is cancelled (settled at 0) and the call is refused. A reservation never
 * settled (a killed run) keeps its estimate for good, as a failed call does in `Budget`: the
 * provider may have billed it. A retry of that call is another provider call, so it makes its
 * own reservation, dated now and checked against the limits as they are now; no reservation is
 * ever reused, so every call that reached a provider is counted once. Whether a call is
 * paid is its provider's billing (src/providers/adapter.ts); free calls are never recorded.
 *
 * A ledger reads only the lines appended since its last read (`LedgerCache`) and keeps running
 * daily and work-item sums, so a reservation's cost does not grow with the file.
 */

export { WORK_ITEM_ENV };

/**
 * The ledger a run with this provider reserves against, with the profile's caps: none when no
 * part of the provider is paid. A single paid provider with no declared limit is refused here,
 * before any spend (`provider_limit_undeclared`). A provider set (src/providers/set.ts) is not
 * checked as a whole: the routes of the settings may name providers this command never calls, so
 * the `Caller` refuses each call whose own provider declares no limit, before its reservation.
 * With no provider yet (a plan made without a key), the ledger still bounds the forecast, as an
 * unknown provider counts as paid.
 */
export function ledgerFor(
  ledger: SpendLedger | undefined,
  provider: GenerationProvider | undefined,
  profile?: Pick<TargetProfile, "spend">,
): SpendLedger | undefined {
  if (provider === undefined) return ledger?.forProfile(profile);
  if (!billingParts(provider).some((b) => b.paid)) return undefined;
  const isSet = (provider as { parts?: unknown }).parts !== undefined;
  if (!isSet) assertLimitsDeclared(provider);
  return ledger?.forProfile(profile);
}
const DAY_MS = 24 * 60 * 60 * 1000;
const EPSILON = 1e-9;

export type SpendLimitName = "daily" | "work-item" | "project";
export type LimitSource = "settings" | "profile";

export interface SpendLimitStatus {
  limit: SpendLimitName;
  /** The work item the limit counts, for the work-item limit. */
  workItem?: string;
  /** The target the limit counts, for the project limit. */
  target?: string;
  limitUsd: number;
  source: LimitSource;
  spentUsd: number;
  remainingUsd: number;
  /**
   * The credits behind `spentUsd`, per provider and basis, for calls whose provider meters in
   * credits: counted over the same reservations as `spentUsd`. Set by `status()` when any
   * metered call is among them.
   */
  credits?: CreditSpend[];
  /** The part of `spentUsd` that is an estimate from list prices; set only when some is. */
  spentEstimatedUsd?: number;
}

export interface SpendStatus {
  ledger: string;
  /** The caps from the settings, before a profile lowers them. */
  caps: { runUsd: number; dailyUsd: number; workItemUsd: number };
  /** Null when no work item is named: only the daily limit applies then. */
  workItem: string | null;
  /** The target profile's file the reservations record; null without one. */
  target: string | null;
  limits: SpendLimitStatus[];
  /** The target's total against the profile's `spend.projectLimitUsd`; null when it sets none. */
  project: ProjectSpend | null;
}

/**
 * What a provider's calls consumed in its own credits, with the USD they settled at. Calls priced
 * at the set rate and calls settled at a list estimate are never summed together: each basis is
 * its own entry, so each dollar figure has one basis.
 */
export interface CreditSpend {
  provider: string;
  credits: number;
  usd: number;
  /** These calls settled at an estimate from list prices, not at a reported cost. */
  estimated: boolean;
  /** Calls whose provider reported no credit count: their credits are unavailable, not 0. */
  uncounted?: number;
}

/** The part of a dollar total that is an estimate from list prices: the estimated credit spend's USD. */
export function estimatedUsd(credits: readonly CreditSpend[] | undefined): number {
  return (credits ?? []).reduce((sum, c) => sum + (c.estimated ? c.usd : 0), 0);
}

/**
 * The words a dollar total carries when part of it is an estimate from list prices: empty when
 * none is, so a total that mixes charges and estimates is never read as all charges.
 */
export function estimateClause(credits: readonly CreditSpend[] | undefined): string {
  const part = estimatedUsd(credits);
  return part > 0 ? `, $${part.toFixed(4)} of it an estimate from list prices` : "";
}

/** One metered call: its credits, null when the provider reported none, and its USD's basis. */
export interface CreditUse {
  credits: number | null;
  estimated: boolean;
}

/**
 * A target's total against its profile's `spend.projectLimitUsd`: what an agent tells a person is
 * left. `forecastUsd` is what the refused request needed, 0 in a status.
 */
export interface ProjectSpend {
  target: string;
  projectLimitUsd: number;
  spentUsd: number;
  remainingUsd: number;
  forecastUsd: number;
}

/**
 * The key of a loaded target profile's target: the real path of its file (`markTarget`). A symbol,
 * so a profile's JSON and digests never carry it; enumerable, so a spread copy keeps it.
 */
export const PROFILE_TARGET: unique symbol = Symbol("assetgrove.profileTarget");

type Targeted = { [PROFILE_TARGET]?: string };

/** Marks a loaded profile with its target. Returns the profile. */
export function markTarget<T extends object>(profile: T, target: string | undefined): T {
  if (target !== undefined) (profile as Targeted)[PROFILE_TARGET] = target;
  return profile;
}

/** The target a profile was loaded from, when it was loaded from a file. */
export function targetOf(profile: object | undefined): string | undefined {
  const target = (profile as Targeted | undefined)?.[PROFILE_TARGET];
  return typeof target === "string" ? target : undefined;
}

/** A call or run refused because it would cross a cross-run limit. Exit 3, like the run's cap. */
export class SpendLimitError extends BudgetExceededError {
  readonly limit: SpendLimitName;
  readonly workItem: string | undefined;
  readonly target: string | undefined;
  readonly limitUsd: number;
  readonly spentUsd: number;
  readonly ledger: string;
  constructor(
    status: SpendLimitStatus,
    requestedUsd: number,
    what: string,
    ledger: string,
    project?: ProjectSpend,
  ) {
    super(status.limitUsd, status.spentUsd, requestedUsd, what);
    this.name = "SpendLimitError";
    this.limit = status.limit;
    this.workItem = status.workItem;
    this.target = status.target;
    if (project !== undefined) this.project = project;
    this.limitUsd = status.limitUsd;
    this.spentUsd = status.spentUsd;
    this.ledger = ledger;
    const estimate = estimateClause(status.credits);
    this.message =
      `refused: ${what} needs $${requestedUsd.toFixed(4)} but the ${limitLabel(status)} has ` +
      `$${status.spentUsd.toFixed(4)} spent${estimate === "" ? "" : `${estimate},`} and ` +
      `$${status.remainingUsd.toFixed(4)} left ` +
      `(spend ledger ${ledger})`;
  }
}

export function limitLabel(status: SpendLimitStatus): string {
  if (status.limit === "daily") return `$${status.limitUsd.toFixed(2)} daily limit (last 24 hours)`;
  if (status.limit === "project")
    return `$${status.limitUsd.toFixed(2)} project limit (spend.projectLimitUsd) for ${status.target}`;
  return `$${status.limitUsd.toFixed(2)} work-item limit for "${status.workItem}"`;
}

type Entry =
  | ({
      op: "reserve";
      id: string;
      at: string;
      route: string;
      workItem?: string;
      target?: string;
      amountUsd: number;
    } & ReserveMeta)
  | { op: "claim"; id: string; at: string; runId: string; callKey: string }
  | {
      op: "settle";
      id: string;
      at: string;
      costUsd: number;
      requestId?: string;
      /** Set on a metered call's settlement: null when its provider reported no count. */
      credits?: number | null;
      estimated?: boolean;
    };

/** What a reservation names beside its route: the provider, the run and the call (design section 3). */
export interface ReserveMeta {
  /** Digest of the locked run directory holding a slot before any call. */
  slotOwner?: string;
  /** The settings id of the provider that serves the call. */
  provider?: string;
  /** The run (`r-<16 hex>`) the call belongs to. */
  runId?: string;
  /** The call's journal key (src/runs/journal.ts). */
  callKey?: string;
  /** The route's estimate, the most the call may cost; reconcile holds a looked-up cost above it. */
  ceilingUsd?: number;
}

/** One paid call of a run as the ledger counts it. */
export interface LedgerCall {
  /** The reservation's ledger id. */
  id: string;
  provider: string;
  callKey?: string;
  /** The settled cost, or the reservation's estimate while unsettled. */
  costUsd: number;
  /** The reservation's route. */
  route: string;
  /** The route's estimate the reservation recorded, else the reserved amount (a reservation that named none). */
  ceilingUsd: number;
  /** The provider's request ID its settlement records, when it records one. */
  requestId?: string;
  /** The work item the reservation counted against, when it named one. */
  workItem?: string;
}

/** One reservation of the ledger with its settlement, as `entries()` lists it. */
export interface LedgerEntry {
  /** The reservation's ledger id. */
  id: string;
  /** When the reservation was made. */
  at: string;
  route: string;
  provider?: string;
  runId?: string;
  callKey?: string;
  workItem?: string;
  /** The target profile's file the call was made for. */
  target?: string;
  /** The reserved estimate. */
  amountUsd: number;
  /** The settled cost, absent while unsettled. */
  costUsd?: number;
  /** When it was settled. */
  settledAt?: string;
  /** The provider's own request ID for the call, when the settlement records one. */
  requestId?: string;
  /**
   * The credits the call consumed in its provider's unit, when its settlement records them; null
   * for a metered call whose provider reported no count.
   */
  credits?: number | null;
  /** Its settlement was an estimate. */
  estimated?: boolean;
}

/** A cap as the settings set it, and the profile's lower value when it has one. */
interface LimitSetting {
  settings: number;
  profile?: number;
}

interface LedgerOptions {
  path: string;
  workItem?: string;
  /** The target profile's file every reservation records. */
  target?: string;
  /** The profile's `spend.projectLimitUsd`, counting the target's reservations. */
  projectLimit?: number;
  caps: { runUsd: number; dailyUsd: number; workItemUsd: number };
  daily: LimitSetting;
  workItemLimit: LimitSetting;
  now?: () => Date;
  /** Shared by the ledgers `forProfile` derives: same file, same work item. */
  cache?: LedgerCache;
}

interface Rec {
  at: number;
  cost: number;
  workItem: string | undefined;
  target: string | undefined;
  /** Counted in the daily sum: `at` is inside the window of the last sync. */
  live: boolean;
  /** Its place in the ledger among the reservations read. */
  seq: number;
  provider: string;
  /** What its settlement reports in credits, when its provider meters them. */
  metered?: CreditUse;
}

/** The spend inside the daily window, on the work item, and on the target. */
type Sums = [daily: number, item: number, project: number];

/** What was read of one ledger file so far, with the running sums over it. */
class LedgerCache {
  private offset = 0;
  private dev = 0;
  private ino = 0;
  private recs = new Map<string, Rec>();
  private settled = new Map<string, number>();
  private meters = new Map<string, CreditUse>();
  /** Dated reservations by time; those before `head` are outside the window. */
  private sorted: Rec[] = [];
  private head = 0;
  private seq = 0;
  private since = Number.NEGATIVE_INFINITY;
  daily = 0;
  item = 0;
  /** All that each target's reservations count. */
  private projects = new Map<string, number>();
  /** A sum was adjusted rather than only added to, so its last digits may drift. */
  drifted = false;

  private readonly workItem: string | undefined;

  constructor(workItem: string | undefined) {
    this.workItem = workItem;
  }

  private reset(): void {
    this.offset = 0;
    this.recs.clear();
    this.settled.clear();
    this.meters.clear();
    this.sorted = [];
    this.head = 0;
    this.since = Number.NEGATIVE_INFINITY;
    this.daily = 0;
    this.item = 0;
    this.projects.clear();
    this.drifted = false;
  }

  /** What the target's reservations count, from the running sums. */
  project(target: string | undefined): number {
    return target === undefined ? 0 : (this.projects.get(target) ?? 0);
  }

  private addProject(rec: Rec, delta: number): void {
    if (rec.target !== undefined)
      this.projects.set(rec.target, (this.projects.get(rec.target) ?? 0) + delta);
  }

  /**
   * Moves the window to `since` and reads the lines appended since the last call. Returns the new
   * reservations, each with the sums of the entries before it, `project` counting `target`'s.
   */
  sync(path: string, since: number, target?: string): { id: string; before: Sums }[] {
    const entries = this.readNew(path);
    this.slide(since);
    const added: { id: string; rec: Rec; before: Sums }[] = [];
    for (const entry of entries) {
      if (entry.op === "claim") continue;
      if (entry.op === "settle") {
        this.settled.set(entry.id, entry.costUsd);
        // A later settle with no credits (reconcile's, at the looked-up cost) keeps the credits
        // and is no longer an estimate, as `entries()` reads it.
        const prior = this.meters.get(entry.id);
        const use =
          entry.credits !== undefined
            ? { credits: entry.credits, estimated: entry.estimated === true }
            : prior !== undefined
              ? { credits: prior.credits, estimated: entry.estimated === true }
              : undefined;
        if (use !== undefined) this.meters.set(entry.id, use);
        const rec = this.recs.get(entry.id);
        if (rec !== undefined && use !== undefined) rec.metered = use;
        if (rec === undefined) continue;
        const delta = entry.costUsd - rec.cost;
        // As the whole-file check did, a reservation counts each earlier one at its last settlement,
        // even one appended after it.
        for (const later of added) {
          if (later.rec.seq <= rec.seq) continue;
          if (rec.live) later.before[0] += delta;
          if (this.counts(rec)) later.before[1] += delta;
          if (target !== undefined && rec.target === target) later.before[2] += delta;
        }
        this.recost(rec, entry.costUsd);
        continue;
      }
      const at = Date.parse(entry.at);
      const rec: Rec = {
        at,
        cost: this.settled.get(entry.id) ?? entry.amountUsd,
        workItem: entry.workItem,
        target: entry.target,
        live: at > this.since,
        seq: this.seq++,
        provider: entry.provider ?? "",
        ...(this.meters.has(entry.id) && {
          metered: this.meters.get(entry.id)!,
        }),
      };
      this.recs.set(entry.id, rec);
      added.push({ id: entry.id, rec, before: [this.daily, this.item, this.project(target)] });
      if (this.counts(rec)) this.item += rec.cost;
      this.addProject(rec, rec.cost);
      if (rec.live) this.daily += rec.cost;
      if (!Number.isNaN(at)) this.insert(rec);
    }
    return added.map(({ id, before }) => ({ id, before }));
  }

  /** Counted in the work-item sum. */
  private counts(rec: Rec): boolean {
    return this.workItem !== undefined && rec.workItem === this.workItem;
  }

  /** What the reservations not yet settled count in each sum: reserved, not yet spent. */
  openSums(target: string | undefined): Sums {
    let daily = 0;
    let item = 0;
    let project = 0;
    for (const [id, rec] of this.recs) {
      if (this.settled.has(id)) continue;
      if (rec.live) daily += rec.cost;
      if (this.counts(rec)) item += rec.cost;
      if (target !== undefined && rec.target === target) project += rec.cost;
    }
    return [daily, item, project];
  }

  /** The sums, added up afresh in ledger order when adjusting may have left them off in the last digits. */
  sums(target: string | undefined): Sums {
    if (!this.drifted) return [this.daily, this.item, this.project(target)];
    let daily = 0;
    let item = 0;
    let project = 0;
    for (const rec of this.recs.values()) {
      if (rec.live) daily += rec.cost;
      if (this.counts(rec)) item += rec.cost;
      if (target !== undefined && rec.target === target) project += rec.cost;
    }
    return [daily, item, project];
  }

  /** The metered calls' credits over each limit's scope, the reservations its `spentUsd` counts. */
  credits(target: string | undefined): Record<SpendLimitName, CreditSpend[]> {
    const out: Record<SpendLimitName, CreditSpend[]> = {
      daily: [],
      "work-item": [],
      project: [],
    };
    for (const rec of this.recs.values()) {
      const use = rec.metered;
      if (use === undefined) continue;
      if (rec.live) addCredits(out.daily, rec.provider, rec.cost, use);
      if (this.counts(rec)) addCredits(out["work-item"], rec.provider, rec.cost, use);
      if (target !== undefined && rec.target === target)
        addCredits(out.project, rec.provider, rec.cost, use);
    }
    return out;
  }

  private recost(rec: Rec, cost: number): void {
    const delta = cost - rec.cost;
    this.drifted ||= delta !== 0;
    rec.cost = cost;
    if (this.counts(rec)) this.item += delta;
    this.addProject(rec, delta);
    if (rec.live) this.daily += delta;
  }

  private insert(rec: Rec): void {
    let i = this.sorted.length;
    while (i > 0 && this.sorted[i - 1]!.at > rec.at) i--;
    this.sorted.splice(i, 0, rec);
    if (i < this.head) this.head++;
  }

  private slide(since: number): void {
    if (since < this.since) {
      this.drifted = true;
      this.daily = 0;
      this.head = this.sorted.length;
      this.sorted.forEach((rec, i) => {
        rec.live = rec.at > since;
        if (rec.live) {
          this.daily += rec.cost;
          this.head = Math.min(this.head, i);
        }
      });
    } else {
      for (; this.head < this.sorted.length && !(this.sorted[this.head]!.at > since); this.head++) {
        const rec = this.sorted[this.head]!;
        if (rec.live) {
          this.daily -= rec.cost;
          this.drifted = true;
        }
        rec.live = false;
      }
    }
    this.since = since;
  }

  private readNew(path: string): Entry[] {
    let fd: number;
    try {
      fd = openSync(path, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.reset();
        return [];
      }
      throw new InputError(`cannot read spend ledger ${path}: ${(error as Error).message}`, {
        cause: error,
      });
    }
    let text = "";
    try {
      const stat = fstatSync(fd);
      if (stat.size < this.offset || stat.dev !== this.dev || stat.ino !== this.ino) {
        this.reset();
        this.dev = stat.dev;
        this.ino = stat.ino;
      }
      const buffer = Buffer.alloc(stat.size - this.offset);
      let got = 0;
      while (got < buffer.length) {
        const n = readSync(fd, buffer, got, buffer.length - got, this.offset + got);
        if (n === 0) break;
        got += n;
      }
      // A trailing partial line waits for the next read.
      const end = buffer.subarray(0, got).lastIndexOf(10) + 1;
      text = buffer.subarray(0, end).toString("utf8");
      this.offset += end;
    } catch (error) {
      throw new InputError(`cannot read spend ledger ${path}: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      closeSync(fd);
    }
    return parseEntries(text);
  }
}

export class SpendLedger {
  readonly path: string;
  readonly workItem: string | undefined;
  readonly target: string | undefined;
  private readonly options: LedgerOptions;
  private readonly now: () => Date;
  private readonly cache: LedgerCache;

  constructor(options: LedgerOptions) {
    this.cache = options.cache ?? new LedgerCache(options.workItem);
    this.options = { ...options, cache: this.cache };
    this.path = options.path;
    this.workItem = options.workItem;
    this.target = options.target;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * The ledger of these settings, `<stateDir>/spend.jsonl`, with their daily and work-item caps.
   * The work item is `workItem` (from `--work-item`), else `ASSETGROVE_WORK_ITEM`.
   */
  static fromSettings(
    settings: Pick<Settings, "stateDir" | "caps">,
    options: { workItem?: string; env?: Env; now?: () => Date } = {},
  ): SpendLedger {
    const workItem = (options.workItem ?? workItemEnv(options.env))?.trim() || undefined;
    return new SpendLedger({
      path: join(settings.stateDir, "spend.jsonl"),
      ...(workItem !== undefined && { workItem }),
      caps: { ...settings.caps },
      daily: { settings: settings.caps.dailyUsd },
      workItemLimit: { settings: settings.caps.workItemUsd },
      ...(options.now !== undefined && { now: options.now }),
    });
  }

  /**
   * This ledger with the target profile's `spend` limits: each lowers its cap, never raises it.
   * A profile loaded from a file (`markTarget`) makes its reservations record that target, and its
   * `spend.projectLimitUsd` caps all that the ledger records for the target.
   */
  forProfile(profile: Pick<TargetProfile, "spend"> | undefined): SpendLedger {
    const spend = profile?.spend;
    const target = targetOf(profile);
    if (spend === undefined && target === undefined) return this;
    if (
      spend !== undefined &&
      (typeof spend !== "object" || spend === null || Array.isArray(spend))
    )
      throw new InputError("profile spend must be an object");
    const daily = profileLimit(spend?.dailyLimitUsd, "spend.dailyLimitUsd");
    const item = profileLimit(spend?.workItemLimitUsd, "spend.workItemLimitUsd");
    const project = profileLimit(spend?.projectLimitUsd, "spend.projectLimitUsd");
    if (project !== undefined && target === undefined)
      throw new InputError(
        "profile spend.projectLimitUsd needs the profile's file, whose path names the project the limit counts",
      );
    const same = target === this.options.target;
    const earlier = same ? this.options.projectLimit : undefined;
    const projectLimit =
      project === undefined
        ? earlier
        : earlier === undefined
          ? project
          : Math.min(earlier, project);
    const { projectLimit: _projectLimit, target: _target, ...options } = this.options;
    return new SpendLedger({
      ...options,
      ...(target !== undefined && { target }),
      ...(projectLimit !== undefined && { projectLimit }),
      daily: withProfile(this.options.daily, daily),
      workItemLimit: withProfile(this.options.workItemLimit, item),
    });
  }

  /** Spend against each limit that applies, from the ledger as it is now. */
  status(): SpendStatus {
    this.cache.sync(this.path, this.now().getTime() - DAY_MS);
    const limits = this.limits(...this.cache.sums(this.target));
    const credits = this.cache.credits(this.target);
    return {
      ledger: this.path,
      caps: { ...this.options.caps },
      workItem: this.workItem ?? null,
      target: this.target ?? null,
      limits: limits.map((l) => {
        if (credits[l.limit].length === 0) return l;
        const estimated = estimatedUsd(credits[l.limit]);
        return {
          ...l,
          credits: credits[l.limit],
          ...(estimated > 0 && { spentEstimatedUsd: estimated }),
        };
      }),
      project: projectSpend(limits, 0) ?? null,
    };
  }

  /**
   * The confirmed cap a settle has just broken, the run's (`runSpentUsd` of `runCapUsd`) first,
   * else a limit here; `addedUsd` is what the settle added, so a cap already broken before it is
   * not broken again. Spend counts only what has settled: an open reservation is not spent.
   */
  brokenCap(runSpentUsd: number, runCapUsd: number, addedUsd?: number): BrokenCap | undefined {
    return brokenCap(runSpentUsd, runCapUsd, this, addedUsd);
  }

  /**
   * The limit the ledger's settled spend has passed, the one most over; undefined when none is
   * passed. With `addedUsd`, only a limit the spend was within before those dollars settled.
   */
  brokenLimit(addedUsd?: number): SpendLimitStatus | undefined {
    const limits = this.status().limits;
    // Reservations count at least what settled: no limit over with them, none over without them.
    if (!limits.some((l) => l.spentUsd > l.limitUsd + EPSILON)) return undefined;
    const [daily, item, project] = this.cache.openSums(this.target);
    const open = { daily, "work-item": item, project };
    let broken: SpendLimitStatus | undefined;
    for (const status of limits) {
      const spentUsd = status.spentUsd - open[status.limit];
      const over = spentUsd - status.limitUsd;
      if (over <= EPSILON) continue;
      if (addedUsd !== undefined && spentUsd - addedUsd > status.limitUsd + EPSILON) continue;
      if (broken === undefined || over > broken.spentUsd - broken.limitUsd)
        broken = { ...status, spentUsd, remainingUsd: 0 };
    }
    return broken;
  }

  /** The limits this ledger applies, as numbers a later reconcile rebuilds it with (`withLimits`). */
  limitsOf(): LedgerLimits {
    return {
      dailyUsd: effective(this.options.daily).usd,
      workItemUsd: effective(this.options.workItemLimit).usd,
      ...(this.workItem !== undefined && { workItem: this.workItem }),
      ...(this.target !== undefined && { target: this.target }),
      ...(this.options.projectLimit !== undefined && { projectUsd: this.options.projectLimit }),
    };
  }

  /** The ledger of these settings with the limits a run applied (`limitsOf`). */
  static withLimits(
    settings: Pick<Settings, "stateDir" | "caps">,
    limits: LedgerLimits,
    now?: () => Date,
  ): SpendLedger {
    return new SpendLedger({
      path: join(settings.stateDir, "spend.jsonl"),
      ...(limits.workItem !== undefined && { workItem: limits.workItem }),
      ...(limits.target !== undefined && { target: limits.target }),
      ...(limits.projectUsd !== undefined && { projectLimit: limits.projectUsd }),
      caps: { ...settings.caps },
      daily: { settings: limits.dailyUsd },
      workItemLimit: { settings: limits.workItemUsd },
      ...(now !== undefined && { now }),
    });
  }

  /**
   * The target's total against the profile's `spend.projectLimitUsd`, with `forecastUsd` the
   * amount asked for; undefined when no project limit applies.
   */
  project(forecastUsd: number): ProjectSpend | undefined {
    if (this.options.projectLimit === undefined || this.target === undefined) return undefined;
    this.cache.sync(this.path, this.now().getTime() - DAY_MS);
    return projectSpend(this.limits(...this.cache.sums(this.target)), forecastUsd);
  }

  /** Throws `SpendLimitError` when `amountUsd` more would cross a limit. Records nothing. */
  check(amountUsd: number, what: string): void {
    this.cache.sync(this.path, this.now().getTime() - DAY_MS);
    this.assertFits(
      this.limits(this.cache.daily, this.cache.item, this.cache.project(this.target)),
      amountUsd,
      what,
    );
  }

  /**
   * Records a reservation of `amountUsd` for a call on `route`, or throws `SpendLimitError` (with
   * the reservation cancelled) when it does not fit beside the reservations recorded before it.
   * Returns the reservation's ledger id, for `settle`.
   */
  reserve(amountUsd: number, what: string, route: string, meta: ReserveMeta = {}): string {
    return this.reserveGroup([{ amountUsd, route, ...meta }], what)[0]!;
  }

  /** Append all slots together. Every competing reservation sees either the whole group or none. */
  reserveGroup(
    calls: readonly (ReserveMeta & { amountUsd: number; route: string })[],
    what: string,
  ): string[] {
    if (!calls.length) return [];
    const at = this.now().toISOString();
    const entries = calls.map((call) => ({
      op: "reserve" as const,
      id: randomUUID(),
      at,
      ...call,
      ...(this.workItem !== undefined && { workItem: this.workItem }),
      ...(this.target !== undefined && { target: this.target }),
    }));
    this.append(...entries);
    const added = this.cache.sync(this.path, this.now().getTime() - DAY_MS, this.target);
    const first = added.find((e) => e.id === entries[0]!.id);
    try {
      if (!first) throw new Error(`spend ledger ${this.path} lost a reservation`);
      this.assertFits(
        this.limits(...first.before),
        calls.reduce((sum, c) => sum + c.amountUsd, 0),
        what,
      );
    } catch (error) {
      for (const entry of entries) this.settle(entry.id, 0);
      throw error;
    }
    return entries.map((e) => e.id);
  }

  /** Attach a slot to its request before dispatch. Only claimed slots appear in runCalls. */
  claim(id: string, runId: string, callKey: string): void {
    this.append({ op: "claim", id, at: this.now().toISOString(), runId, callKey });
  }

  /** Called under the run lock, before checking the resumed forecast. */
  releaseUnused(slotOwner: string): void {
    const unused = new Set<string>();
    for (const entry of this.read()) {
      if (entry.op === "reserve") {
        if (entry.slotOwner === slotOwner) unused.add(entry.id);
      } else unused.delete(entry.id);
    }
    for (const id of unused) this.settle(id, 0);
  }

  /**
   * The paid calls of one run, every attempt's, each with what the ledger counts for it: its settled cost, or its estimate while unsettled. Spends nothing.
   */
  runCalls(runId: string): LedgerCall[] {
    const entries = this.read();
    const settled = new Map<string, Extract<Entry, { op: "settle" }>>();
    for (const e of entries) if (e.op === "settle") settled.set(e.id, e);
    const calls: LedgerCall[] = [];
    for (const e of entries) {
      if (e.op !== "reserve" || e.runId !== runId) continue;
      const settle = settled.get(e.id);
      calls.push({
        id: e.id,
        provider: e.provider ?? "",
        ...(e.callKey !== undefined && { callKey: e.callKey }),
        costUsd: settle?.costUsd ?? e.amountUsd,
        route: e.route,
        ceilingUsd: e.ceilingUsd ?? e.amountUsd,
        ...(typeof settle?.requestId === "string" && { requestId: settle.requestId }),
        ...(e.workItem !== undefined && { workItem: e.workItem }),
      });
    }
    return calls;
  }

  /**
   * Every reservation in the ledger, in order, each with its settlement (the last one, when a
   * reservation was settled more than once). Spends nothing.
   */
  entries(): LedgerEntry[] {
    const entries = this.read();
    const settles = new Map<string, Extract<Entry, { op: "settle" }>>();
    const settledCredits = new Map<string, number | null>();
    for (const e of entries) {
      if (e.op !== "settle") continue;
      settles.set(e.id, e);
      if (e.credits !== undefined) settledCredits.set(e.id, e.credits);
    }
    const out: LedgerEntry[] = [];
    for (const e of entries) {
      if (e.op !== "reserve") continue;
      const settle = settles.get(e.id);
      const credits = settledCredits.get(e.id);
      out.push({
        id: e.id,
        at: e.at,
        route: e.route,
        ...(e.provider !== undefined && { provider: e.provider }),
        ...(e.runId !== undefined && { runId: e.runId }),
        ...(e.callKey !== undefined && { callKey: e.callKey }),
        ...(e.workItem !== undefined && { workItem: e.workItem }),
        ...(e.target !== undefined && { target: e.target }),
        amountUsd: e.amountUsd,
        ...(settle !== undefined && { costUsd: settle.costUsd, settledAt: settle.at }),
        ...(typeof settle?.requestId === "string" && { requestId: settle.requestId }),
        ...(credits !== undefined && { credits }),
        ...(settle?.estimated === true && { estimated: true }),
      });
    }
    return out;
  }

  /**
   * Records what a reserved call actually cost, and the provider's own request ID for the call
   * when it gave one (reconcile looks the call up by it).
   */
  settle(
    id: string,
    costUsd: number,
    options: {
      requestId?: string | undefined;
      credits?: CreditUse | undefined;
    } = {},
  ): void {
    const { requestId, credits } = options;
    this.append({
      op: "settle",
      id,
      at: this.now().toISOString(),
      costUsd,
      ...(requestId !== undefined && { requestId }),
      ...(credits !== undefined && { credits: credits.credits }),
      ...(credits?.estimated === true && { estimated: true }),
    });
  }

  /** Appends the spend hold `holdOf` builds for a finding, beside this ledger (`<stateDir>/holds.jsonl`), and returns it. */
  hold(finding: HoldFinding): Hold {
    return appendHold(dirname(this.path), holdOf(finding), this.now());
  }

  private assertFits(limits: SpendLimitStatus[], amountUsd: number, what: string): void {
    // Nothing to spend is never refused, even when actual costs have run past a limit.
    if (amountUsd <= 0) return;
    let crossed: SpendLimitStatus | undefined;
    for (const limit of limits) {
      if (limit.spentUsd + amountUsd > limit.limitUsd + EPSILON)
        if (crossed === undefined || limit.remainingUsd < crossed.remainingUsd) crossed = limit;
    }
    // The refusal names the lowest limit that applies: the one with the least left.
    if (crossed !== undefined)
      throw new SpendLimitError(
        crossed,
        amountUsd,
        what,
        this.path,
        projectSpend(limits, amountUsd),
      );
  }

  /** Each applicable limit, given the spend inside the daily window, on this work item and on the target. */
  private limits(daily: number, item: number, project: number): SpendLimitStatus[] {
    const status = (
      limit: SpendLimitName,
      setting: LimitSetting,
      spentUsd: number,
    ): SpendLimitStatus => {
      const { usd, source } = effective(setting);
      return {
        limit,
        ...(limit === "work-item" && { workItem: this.workItem }),
        ...(limit === "project" && { target: this.target }),
        limitUsd: usd,
        source,
        spentUsd,
        remainingUsd: Math.max(0, usd - spentUsd),
      };
    };
    return [
      status("daily", this.options.daily, daily),
      ...(this.workItem !== undefined
        ? [status("work-item", this.options.workItemLimit, item)]
        : []),
      // The project limit has no settings cap: it is the profile's alone, and lowers no other.
      ...(this.options.projectLimit !== undefined && this.target !== undefined
        ? [
            status(
              "project",
              { settings: Number.POSITIVE_INFINITY, profile: this.options.projectLimit },
              project,
            ),
          ]
        : []),
    ];
  }

  private read(): Entry[] {
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new InputError(`cannot read spend ledger ${this.path}: ${(error as Error).message}`, {
        cause: error,
      });
    }
    const entries = parseEntries(text);
    // Group slots predate the request. Join claims to their reservations for resume and reconciliation.
    const reservations = new Map<string, ReserveMeta>();
    for (const entry of entries) {
      if (entry.op === "reserve") reservations.set(entry.id, entry);
      else if (entry.op === "claim") {
        const slot = reservations.get(entry.id);
        if (slot) {
          slot.callKey = entry.callKey;
          slot.runId = entry.runId;
        }
      }
    }
    return entries;
  }

  /** One `appendFileSync` is one O_APPEND write, so concurrent appends never interleave. */
  private append(...entries: Entry[]): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, entries.map((entry) => JSON.stringify(entry) + "\n").join(""), {
        mode: 0o600,
      });
    } catch (error) {
      throw new InputError(`cannot write spend ledger ${this.path}: ${(error as Error).message}`, {
        cause: error,
      });
    }
  }
}

function parseEntries(text: string): Entry[] {
  const entries: Entry[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue; // A line torn by a crash mid-write records nothing usable.
    }
    if (isEntry(value)) entries.push(value);
  }
  return entries;
}

function isEntry(value: unknown): value is Entry {
  if (typeof value !== "object" || value === null) return false;
  const e = value as Record<string, unknown>;
  if (typeof e["id"] !== "string" || typeof e["at"] !== "string") return false;
  if (e["op"] === "claim")
    return typeof e["runId"] === "string" && typeof e["callKey"] === "string";
  if (e["op"] === "reserve")
    return (
      typeof e["route"] === "string" &&
      typeof e["amountUsd"] === "number" &&
      Number.isFinite(e["amountUsd"]) &&
      (e["workItem"] === undefined || typeof e["workItem"] === "string") &&
      (e["target"] === undefined || typeof e["target"] === "string") &&
      ["provider", "runId", "callKey"].every((k) => e[k] === undefined || typeof e[k] === "string")
    );
  return (
    e["op"] === "settle" &&
    typeof e["costUsd"] === "number" &&
    Number.isFinite(e["costUsd"]) &&
    (e["credits"] === undefined || e["credits"] === null || typeof e["credits"] === "number") &&
    (e["estimated"] === undefined || typeof e["estimated"] === "boolean")
  );
}

/** The project limit among `limits` as `ProjectSpend`, asked `forecastUsd`; undefined without one. */
function projectSpend(limits: SpendLimitStatus[], forecastUsd: number): ProjectSpend | undefined {
  const project = limits.find((l) => l.limit === "project");
  if (project?.target === undefined) return undefined;
  return {
    target: project.target,
    projectLimitUsd: project.limitUsd,
    spentUsd: project.spentUsd,
    remainingUsd: project.remainingUsd,
    forecastUsd,
  };
}

function effective(setting: LimitSetting): { usd: number; source: LimitSource } {
  if (setting.profile !== undefined && setting.profile < setting.settings)
    return { usd: setting.profile, source: "profile" };
  return { usd: setting.settings, source: "settings" };
}

function withProfile(setting: LimitSetting, value: number | undefined): LimitSetting {
  if (value === undefined) return setting;
  const profile = setting.profile === undefined ? value : Math.min(setting.profile, value);
  return { ...setting, profile };
}

function profileLimit(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    throw new InputError(`profile ${field} must be a non-negative number of USD`);
  return value;
}

/**
 * A spend hold (design section 3). Holds are appended to `<stateDir>/holds.jsonl`; every paid run
 * is refused (exit 3 `spend_hold`) while one is not listed in the settings' `spend.acknowledgedHolds`.
 * Every hold names its reason and says why in plain words; `holdOf` builds them all.
 */
export type Hold = HoldFields &
  (
    | { reason: "reconcile-gap" }
    | {
        /**
         * A cost settled or found above its estimate took the spend past a confirmed cap it was
         * within before (`ledgerUsd` the estimate, `providerUsd` the cost).
         */
        reason: "cap-broken";
        /** The cap the spend broke: the run's, or a ledger limit (`daily`, `work-item`, `project`). */
        cap: "run" | SpendLimitName;
        /** That cap's limit, in USD. */
        capUsd: number;
        /** The spend against that cap after the settle, in USD. */
        spentUsd: number;
      }
  );

interface HoldFields {
  /** 16 hex digits; a person lists it in `spend.acknowledgedHolds` to clear the hold. */
  id: string;
  at: string;
  provider: string;
  runId: string;
  ledgerUsd: number;
  providerUsd: number;
  gapUsd: number;
  /** The call's route (`<providerId>:<operation>:<model>`), when the hold is for one route. */
  route?: string;
  /** The caps the run confirmed when the hold was raised. */
  caps: RunCaps;
  /** Why the hold was raised, in plain words. */
  why: string;
}

/** A hold before it is recorded with its id and time. */
export type NewHold = WithoutIdentity<Hold>;
type WithoutIdentity<H> = H extends unknown ? Omit<H, "id" | "at"> : never;

/** What a hold is raised for: a gap above the reconcile margin, or a cap the costs broke. */
export type HoldFinding =
  | {
      reason: "reconcile-gap";
      provider: string;
      runId: string;
      ledgerUsd: number;
      providerUsd: number;
      marginUsd: number;
      caps: RunCaps;
    }
  | {
      reason: "cap-broken";
      provider: string;
      runId: string;
      /** `settled`: a call settled at its cost; `found`: reconcile looked its cost up. */
      how: "settled" | "found";
      /** The calls whose cost passed what the ledger counted: each one's estimate and cost. */
      calls: { route?: string; estimateUsd: number; costUsd: number }[];
      broken: BrokenCap;
      caps: RunCaps;
    };

/** The one builder of a hold and its `why`. */
export function holdOf(finding: HoldFinding): NewHold {
  const usd = (n: number) => `$${n.toFixed(4)}`;
  const { provider, runId, caps } = finding;
  if (finding.reason === "reconcile-gap") {
    const { ledgerUsd, providerUsd, marginUsd } = finding;
    const gapUsd = Math.abs(providerUsd - ledgerUsd);
    return {
      reason: "reconcile-gap",
      provider,
      runId,
      ledgerUsd,
      providerUsd,
      gapUsd,
      caps,
      why: `the provider's usage is ${usd(providerUsd)} and the ledger's ${usd(ledgerUsd)}, a gap of ${usd(gapUsd)}, above the ${usd(marginUsd)} reconcile margin`,
    };
  }
  const { calls, broken, how } = finding;
  const estimateUsd = calls.reduce((sum, c) => sum + c.estimateUsd, 0);
  const costUsd = calls.reduce((sum, c) => sum + c.costUsd, 0);
  const one = calls.length === 1 ? calls[0] : undefined;
  let what: string;
  if (one === undefined) {
    what = `${calls.length} calls were found to cost ${usd(costUsd)} together, against ${usd(estimateUsd)} estimated`;
  } else {
    const call = one.route === undefined ? "a call" : `a call on route ${one.route}`;
    const versus =
      one.costUsd > one.estimateUsd + EPSILON
        ? `above its ${usd(one.estimateUsd)} estimate`
        : `within its ${usd(one.estimateUsd)} estimate${how === "settled" ? " after other calls cost more than theirs" : ""}`;
    what = `${call} ${how === "settled" ? "settled at" : "was found to cost"} ${usd(one.costUsd)}, ${versus}`;
  }
  const routes = [...new Set(calls.map((c) => c.route))];
  const route = routes.length === 1 ? routes[0] : undefined;
  return {
    reason: "cap-broken",
    provider,
    runId,
    ledgerUsd: estimateUsd,
    providerUsd: costUsd,
    gapUsd: costUsd - estimateUsd,
    ...(route !== undefined && { route }),
    cap: broken.cap,
    capUsd: broken.capUsd,
    spentUsd: broken.spentUsd,
    caps,
    why: `${what}, and ${broken.says}`,
  };
}

/** The limits a ledger applies, as numbers: what a run's reconcile rebuilds its ledger with. */
export interface LedgerLimits {
  dailyUsd: number;
  workItemUsd: number;
  workItem?: string;
  projectUsd?: number;
  target?: string;
}

/** The caps a run confirmed: its own and the spend ledger's limits, as the run applied them. */
export interface RunCaps {
  runUsd: number;
  limits: LedgerLimits;
}

/** A cap a person confirmed that the spend has passed, with how to say so. */
export interface BrokenCap {
  cap: "run" | SpendLimitName;
  capUsd: number;
  spentUsd: number;
  /** Plain words, e.g. "the run has now spent $1.0300 of its $1.00 cap". */
  says: string;
}

/**
 * The confirmed cap the spend has passed, if any: the run's cap first, else the ledger limit the
 * settled spend is most over. `runSpentUsd` is what the run has spent, the settle included; with
 * `addedUsd`, what the settle added, only a cap the spend was within before it counts.
 */
export function brokenCap(
  runSpentUsd: number,
  runCapUsd: number,
  ledger: SpendLedger | undefined,
  addedUsd?: number,
): BrokenCap | undefined {
  if (
    runSpentUsd > runCapUsd + EPSILON &&
    (addedUsd === undefined || runSpentUsd - addedUsd <= runCapUsd + EPSILON)
  )
    return {
      cap: "run",
      capUsd: runCapUsd,
      spentUsd: runSpentUsd,
      says: `the run has now spent $${runSpentUsd.toFixed(4)} of its $${runCapUsd.toFixed(2)} cap`,
    };
  const limit = ledger?.brokenLimit(addedUsd);
  if (limit === undefined) return undefined;
  return {
    cap: limit.limit,
    capUsd: limit.limitUsd,
    spentUsd: limit.spentUsd,
    says: `the ${limitLabel(limit)} has now spent $${limit.spentUsd.toFixed(4)}`,
  };
}

export const HOLDS_FILE = "holds.jsonl";

/** `<stateDir>/holds.jsonl`. */
export function holdsPath(stateDir: string): string {
  return join(stateDir, HOLDS_FILE);
}

/** Every hold recorded under a state directory, oldest first. */
export function readHolds(stateDir: string): Hold[] {
  const holds: Hold[] = [];
  for (const value of readJsonLines(holdsPath(stateDir), "spend holds")) {
    const h = value as Record<string, unknown>;
    if (
      typeof h["id"] === "string" &&
      typeof h["at"] === "string" &&
      typeof h["provider"] === "string" &&
      typeof h["runId"] === "string" &&
      ["ledgerUsd", "providerUsd", "gapUsd"].every((k) => typeof h[k] === "number")
    )
      holds.push(value as Hold);
  }
  return holds;
}

/** Appends a hold with a new id and returns it. */
export function appendHold(stateDir: string, hold: NewHold, now: Date = new Date()): Hold {
  const recorded: Hold = { id: randomBytes(8).toString("hex"), at: now.toISOString(), ...hold };
  appendJsonLine(holdsPath(stateDir), recorded, "spend holds");
  return recorded;
}

/** The holds the settings do not acknowledge. */
export function openHolds(settings: Pick<Settings, "stateDir" | "spend">): Hold[] {
  const acknowledged = new Set(settings.spend.acknowledgedHolds.map((id) => id.toLowerCase()));
  return readHolds(settings.stateDir).filter((h) => !acknowledged.has(h.id.toLowerCase()));
}

/** A paid run refused while a hold is not acknowledged. Exit 3 `spend_hold`. */
export class SpendHoldError extends Error {
  readonly code = "spend_hold";
  readonly holds: Hold[];
  constructor(holds: Hold[]) {
    const ids = holds.map((h) => h.id).join(", ");
    const why = holds.map((h) => `${h.id}: ${h.why}`).join("; ");
    super(
      `refused: spend hold ${ids}: ${why}; after a person has looked, list the id in the developer settings' spend.acknowledgedHolds`,
    );
    this.name = "SpendHoldError";
    this.holds = holds;
  }
}

/** Throws `SpendHoldError` while a hold is not acknowledged. */
export function assertNoOpenHold(settings: Pick<Settings, "stateDir" | "spend">): void {
  const holds = openHolds(settings);
  if (holds.length > 0) throw new SpendHoldError(holds);
}

/** The JSON values of a JSON Lines file; none when it is missing. A torn line is skipped. */
export function readJsonLines(path: string, what: string): unknown[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new InputError(`cannot read ${what} ${path}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  const values: unknown[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const value: unknown = JSON.parse(line);
      if (typeof value === "object" && value !== null) values.push(value);
    } catch {
      // A line torn by a crash mid-write records nothing usable.
    }
  }
  return values;
}

/** Appends one JSON line in one O_APPEND write. */
export function appendJsonLine(path: string, value: unknown, what: string): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  } catch (error) {
    throw new InputError(`cannot write ${what} ${path}: ${(error as Error).message}`, {
      cause: error,
    });
  }
}
