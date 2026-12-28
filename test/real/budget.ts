/**
 * Real checks share one run cap in one process. The leg's ledger persists across runs, under
 * ASSETGROVE_REAL_LEDGER or <state home>/assetgrove/real-checks/<leg>. Every check reserves
 * through the product against both what remains of the run and what remains of the leg.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { stateHome, type Env } from "../../src/env.ts";
import type { Script } from "../../src/gateway/scripted.ts";
import { providerOfAdapter, type ConfiguredProvider } from "../../src/providers/adapter.ts";
import { defaultRoutes, type Routes } from "../../src/routes.ts";
import { loadSettings, type ProviderSettings, type Settings } from "../../src/settings.ts";
import { digestOf } from "../../src/confirm/records.ts";
import { withConfirmedSpend } from "../fixtures/clearance.ts";
import { ledgerFor, SpendLedger } from "../../src/spend.ts";

export const TOTAL_USD = 35;
export const SHARES = { ci: 25, local: 10, reserve: 0 } as const;
export const RUN_USD = 10;
export const ANIMATION_QA_CAP = 0.32;
export function qaBatch(repeats: number): number {
  return Math.floor(0.64 / (repeats * defaultRoutes.vision.estimatedCostUsd));
}
export const WORK_ITEM = "real-checks";
export const LEDGER_ENV = "ASSETGROVE_REAL_LEDGER";

export type Leg = "ci" | "local";

/** `ci` when the `CI` variable is set to anything but empty, `0` or `false`. */
export function legOf(env: Env = process.env): Leg {
  const ci = env["CI"]?.trim().toLowerCase();
  return ci && ci !== "0" && ci !== "false" ? "ci" : "local";
}

/** The persistent ledger directory of a leg. */
export function ledgerDirOf(env: Env = process.env, leg: Leg = legOf(env)): string {
  return env[LEDGER_ENV] || join(stateHome(env), "assetgrove", "real-checks", leg);
}

/**
 * When this run started: this module loads once per `pnpm test:real` invocation, before any check
 * calls a provider. Ledger entries reserved before it are earlier runs' (test/real/reconcile.ts).
 */
export const RUN_STARTED_AT = new Date();

/** Work-item spend in each ledger directory when this process (one run) first opened it. */
const runStarts = new Map<string, number>();

/** The reason a check skips when one of `keys` is unset, else false. */
export function skipWithout(...keys: string[]): string | false {
  const missing = keys.filter((k) => !process.env[k]);
  return missing.length > 0 ? `${missing.join(" and ")} not set` : false;
}

export interface RealBudgetOptions {
  /** The environment keys are read from; `process.env` by default. Never modified. */
  env?: Env;
  /** Overrides the leg's ledger directory. */
  ledgerDir?: string;
  /** Overrides the leg's share (tests). */
  shareUsd?: number;
  /** Extra provider entries, each with its declared limit (tests pass a scripted one). */
  providers?: Record<string, ProviderSettings>;
}

export interface RealBudget {
  leg: Leg;
  shareUsd: number;
  ledgerDir: string;
  /** The settings the product loaded from the temporary file. */
  settings: Settings;
  /** The env the product reads: the caller's, with `ASSETGROVE_CONFIG` naming the temporary file. */
  env: Env;
  /** The cross-run ledger under the work item `real-checks`. */
  ledger: SpendLedger;
  /** What is left of this leg's share, from the ledger as it is now. */
  budgetLeftUsd(): number;
  /** What is left of the run cap, which every check in this process (one run) shares. */
  runLeftUsd(): number;
  /** The provider the settings make for an adapter. */
  provider(adapter: string, script?: Script): ConfiguredProvider;
  /**
   * A check's budget: refuses (`BudgetExceededError`, exit 3) before any call when `forecastUsd` is
   * above what is left of the run cap or the budget left.
   */
  begin(forecastUsd: number, what: string, provider?: ConfiguredProvider): Budget;
  /** A recorded, budgeted caller on `provider`, after `begin` accepts the forecast. */
  caller(
    provider: ConfiguredProvider,
    forecastUsd: number,
    what: string,
    routes?: Routes,
    capUsd?: number,
  ): { caller: Caller; budget: Budget };
  /** Runs `body` with the clearance of a headless spend confirmation: a paid call needs one. */
  cleared<T>(what: string, body: () => Promise<T>): Promise<T>;
}

/** Writes the temporary settings and loads them through the product. */
export function realBudget(options: RealBudgetOptions = {}): RealBudget {
  const baseEnv = options.env ?? process.env;
  const leg = legOf(baseEnv);
  const shareUsd = options.shareUsd ?? SHARES[leg];
  const ledgerDir = options.ledgerDir ?? ledgerDirOf(baseEnv, leg);
  const limit = { kind: "key-budget", usd: shareUsd } as const;
  const file = {
    format: "assetgrove-settings/2",
    stateDir: ledgerDir,
    caps: { runUsd: RUN_USD, dailyUsd: shareUsd, workItemUsd: shareUsd },
    // The person who runs a real check confirms its spend by running it (design section 7).
    headless: { operator: `real-checks:${leg}` },
    providers: {
      "vercel-ai-gateway": { limit },
      tripo: { limit, usdPerCredit: 0.01 },
      ...options.providers,
    },
  };
  const dir = mkdtempSync(join(tmpdir(), "assetgrove-real-"));
  const path = join(dir, "settings.json");
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  const env: Env = { ...baseEnv, ASSETGROVE_CONFIG: path };
  const settings = loadSettings({ env, cwd: dir });
  const ledger = SpendLedger.fromSettings(settings, { workItem: WORK_ITEM, env });
  const workItem = () => ledger.status().limits.find((l) => l.limit === "work-item");
  const budgetLeftUsd = () => workItem()?.remainingUsd ?? 0;
  const spentUsd = () => workItem()?.spentUsd ?? 0;
  if (!runStarts.has(ledgerDir)) runStarts.set(ledgerDir, spentUsd());
  const runStart = runStarts.get(ledgerDir) ?? 0;
  const runLeftUsd = () => Math.max(0, settings.caps.runUsd - (spentUsd() - runStart));
  const provider = (adapter: string, script?: Script) =>
    providerOfAdapter(settings, adapter, { env, ...(script !== undefined && { script }) });
  const begin = (forecastUsd: number, what: string, configured?: ConfiguredProvider) => {
    const runLedger =
      configured === undefined ? ledger : ledgerFor(ledger, configured.provider, undefined);
    const budget = new Budget(runLeftUsd(), runLedger);
    budget.check(forecastUsd, what);
    return budget;
  };
  return {
    leg,
    shareUsd,
    ledgerDir,
    settings,
    env,
    ledger,
    budgetLeftUsd,
    runLeftUsd,
    provider,
    begin,
    cleared(what, body) {
      const request = { command: "real-check", what, inputs: {}, forecastUsd: 0, capUsd: 0 };
      return withConfirmedSpend(
        { kind: "spend", id: digestOf(request), summary: what, details: {}, body: request },
        { settings },
        body,
      );
    },
    caller(configured, forecastUsd, what, routes = defaultRoutes, capUsd = RUN_USD) {
      const budget = new Budget(
        Math.min(runLeftUsd(), capUsd),
        ledgerFor(ledger, configured.provider, undefined),
      );
      budget.check(forecastUsd, what);
      const caller = new Caller({
        provider: configured.provider,
        providerName: configured.id,
        budget,
        routes,
        log: (line) => console.log(line),
      });
      return { caller, budget };
    },
  };
}
