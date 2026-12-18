import { InputError } from "../errors.ts";
import { loadProfile } from "../inputs.ts";
import { checkLimit } from "../limits.ts";
import type { LimitCheck } from "../limits.ts";
import { createProviders, providerOfAdapter } from "../providers/adapter.ts";
import { loadScript, spendLedger } from "../providers/index.ts";
import { expiredLookups, retryPending } from "../reconcile.ts";
import type { ReconcileEntry } from "../reconcile.ts";
import { estimateClause, limitLabel, readHolds } from "../spend.ts";
import type { Hold } from "../spend.ts";
import type { ProviderContext } from "../providers/index.ts";
import type { TargetProfile } from "../types.ts";
import { creditLine, refusal, usd } from "./result.ts";
import { defineCommand } from "./types.ts";

interface SpendArgs {
  action?: string;
  provider?: string;
  workItem?: string;
  profile?: string;
  providerScript?: string;
}

const ACTIONS = ["status", "check"] as const;

function describe(p: LimitCheck): string {
  const limit = p.limit
    ? `declared (${p.limit.kind}${p.limit.usd !== undefined ? ` $${p.limit.usd}` : ""})`
    : "not declared";
  const r = p.reading;
  const reading =
    r?.balance !== undefined && r.unit !== undefined
      ? `, reading ${r.balance} ${r.unit}${r.balanceUsd !== undefined ? ` ($${r.balanceUsd.toFixed(2)})` : ""}`
      : r?.balanceUsd !== undefined
        ? `, reading $${r.balanceUsd.toFixed(2)}`
        : "";
  const note = p.note !== undefined ? ` (${p.note})` : "";
  return `${p.provider} (${p.adapter}): limit ${limit}, ${p.verified ? "verified" : "not verified"}${reading}${note}`;
}

/** A spend hold with whether the settings acknowledge it and, while open, what clears it. */
export type HoldStanding = Hold & {
  acknowledged: boolean;
  /** What happens next, in the words `spend status` and `status` both show; null once acknowledged. */
  next: string | null;
};

/** What clears an open hold: a person, through the one tool that writes the acknowledgement. */
export function holdNext(id: string): string {
  return `paid runs are refused until a person has looked and lists it with settings change --acknowledge-holds ${id} (MCP tool settings_change)`;
}

/**
 * The ledger's status, today's spend (the last 24 hours) and every spend hold with whether it is
 * acknowledged and what clears it: one reading shared by `spend status` and `status`.
 */
export function spendStanding(ctx: ProviderContext, workItem?: string, profile?: TargetProfile) {
  const status = spendLedger(ctx, workItem).forProfile(profile).status();
  const daily = status.limits.find((l) => l.limit === "daily");
  const acknowledged = new Set(ctx.settings.spend.acknowledgedHolds.map((id) => id.toLowerCase()));
  const holds: HoldStanding[] = readHolds(ctx.settings.stateDir).map((h) => {
    const done = acknowledged.has(h.id.toLowerCase());
    return { ...h, acknowledged: done, next: done ? null : holdNext(h.id) };
  });
  return { status, today: { spentUsd: daily?.spentUsd ?? 0 }, holds };
}

export const spendCommand = defineCommand<SpendArgs>({
  name: "spend",
  tool: "spend",
  summary: "show the spend ledger and caps, or check each provider's declared limit",
  details: `Actions (the spend tool takes the action as its action argument):
  status  the ledger (<stateDir>/spend.jsonl), the caps from the settings, today's spend (last 24
          hours), the work item (--work-item or ASSETGROVE_WORK_ITEM) with its spend, and the
          spend holds (<stateDir>/holds.jsonl), each with whether the settings acknowledge it.
          With --profile, the profile's lower limits, and its project's total against its
          spend.projectLimitUsd when it sets one (project: target, projectLimitUsd, spentUsd,
          remainingUsd, forecastUsd)
  check   per configured provider (--provider narrows it): whether a limit is declared, the
          provider's reading where it gives one to an ordinary key (gateway credits, Tripo
          balance, OpenRouter key limit) and whether the reading verifies the limit. Exits 3 provider_limit_mismatch
          when a reading contradicts a declared limit.
Spends nothing and writes nothing.`,
  input: {
    type: "object",
    properties: {
      action: { type: "string", description: "status or check", placeholder: "<status|check>" },
      provider: {
        type: "string",
        description: "check only this provider (its settings id)",
        placeholder: "<id>",
      },
      workItem: {
        type: "string",
        description: "the work item whose spend status reports",
        placeholder: "<label>",
      },
      profile: {
        type: "string",
        description: "the target profile whose spend limits and project total status reports",
        placeholder: "<profile.json>",
      },
      providerScript: {
        type: "string",
        description: "the scripted provider's module, whose limitReading check reads",
        placeholder: "<module>",
      },
    },
    additionalProperties: false,
  },
  positionals: [{ name: "action" }],
  effect: { readOnly: true, spends: "never", writes: "none" },
  async run(args, ctx) {
    const action = args.action;
    if (action === undefined || !(ACTIONS as readonly string[]).includes(action))
      throw new InputError(`spend requires ${ACTIONS.join(" or ")}`);
    if (action === "status") {
      const profile = args.profile === undefined ? undefined : await loadProfile(args.profile);
      const { status, today, holds } = spendStanding(
        ctx,
        args.workItem ?? ctx.workItem,
        profile?.value,
      );
      const expired = expiredLookups(ctx.settings.stateDir);
      const fields = { ...status, today, holds, expiredLookups: expired };
      const { caps } = status;
      const human = [
        `spend ledger ${status.ledger}`,
        `caps: run $${caps.runUsd.toFixed(2)}, daily $${caps.dailyUsd.toFixed(2)}, work item $${caps.workItemUsd.toFixed(2)}`,
        `work item: ${status.workItem ?? "none"}`,
        ...(status.target !== null ? [`target: ${status.target}`] : []),
        ...status.limits.flatMap((l) => [
          `  ${limitLabel(l)}: ${usd(l.spentUsd)} spent${estimateClause(l.credits)}, ${usd(l.remainingUsd)} left`,
          ...(l.credits ?? []).map((c) => `    credits ${creditLine(c)}`),
        ]),
        `holds: ${holds.length === 0 ? "none" : ""}`,
        ...holds.map(
          (h) =>
            `  ${h.id} ${h.provider} run ${h.runId}: ${h.why}${h.next === null ? ", acknowledged" : `, open: ${h.next}`}`,
        ),
        ...expired.map(
          (e) =>
            `expired lookup ${e.id} ${e.provider} run ${e.runId}: the provider never reported the call costs; nothing was compared`,
        ),
      ].join("\n");
      return { exitCode: 0, fields, human };
    }

    const providerScript = args.providerScript ?? ctx.providerScript;
    const script = providerScript !== undefined ? await loadScript(providerScript, ctx) : undefined;
    const options = { ...(ctx.env && { env: ctx.env }), ...(script && { script }) };
    const configured = createProviders(ctx.settings, {
      ...options,
      ...(ctx.extensions && { adapters: ctx.extensions.adapters }),
    });
    if (script !== undefined && !configured.some((c) => c.adapter.id === "scripted"))
      configured.push(providerOfAdapter(ctx.settings, "scripted", options));
    const selected =
      args.provider === undefined ? configured : configured.filter((c) => c.id === args.provider);
    if (args.provider !== undefined && selected.length === 0)
      throw new InputError(`no provider "${args.provider}" in the developer settings`);
    const providers: LimitCheck[] = [];
    for (const c of selected) providers.push(await checkLimit(c.provider.billing));
    const fields = { providers };
    const human = providers.map(describe).join("\n") || "no providers configured";
    const mismatch = providers.find((p) => p.mismatch);
    if (mismatch !== undefined)
      return refusal(
        "provider_limit_mismatch",
        `provider "${mismatch.provider}": ${mismatch.note ?? "the reading contradicts the declared limit"}`,
        fields,
        human,
      );
    return { exitCode: 0, fields, human };
  },
});

interface ReconcileArgs {
  providerScript?: string;
}

function describeReconcile(e: ReconcileEntry): string {
  const amounts =
    e.ledgerUsd !== undefined && e.providerUsd !== undefined
      ? `: ledger ${usd(e.ledgerUsd)}, provider ${usd(e.providerUsd)}, gap ${usd(e.gapUsd ?? 0)}`
      : "";
  const hold = e.holdId !== undefined ? `, hold ${e.holdId}` : "";
  const note = e.note !== undefined ? ` (${e.note})` : "";
  return `${e.provider} run ${e.runId ?? "?"}: ${e.status}${amounts}${hold}${note}`;
}

export const spendReconcileCommand = defineCommand<ReconcileArgs>({
  name: "spend reconcile",
  tool: "spend_reconcile",
  summary: "retry the pending reconcile lookups against the providers' own usage",
  details: `Retries each pending lookup (<stateDir>/reconcile.jsonl): a run whose per-call costs the
provider had not reported when it ended. Once every call is reported, the run's ledger spend is
compared with the provider's; a gap above max(reconcile.marginUsd, reconcile.marginPct% of the
ledger spend) appends a spend hold to <stateDir>/holds.jsonl, and every paid run then exits 3
spend_hold until the hold's id is listed in the settings' spend.acknowledgedHolds. A paid run
also retries them at its start. Reads the providers' usage and spends nothing.`,
  input: {
    type: "object",
    properties: {
      providerScript: {
        type: "string",
        description: "the scripted provider's module, whose callCost the lookups read",
        placeholder: "<module>",
      },
    },
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "state" },
  async run(args, ctx) {
    const providerScript = args.providerScript ?? ctx.providerScript;
    const script = providerScript !== undefined ? await loadScript(providerScript, ctx) : undefined;
    const providers = createProviders(ctx.settings, {
      ...(ctx.env && { env: ctx.env }),
      ...(script && { script }),
      ...(ctx.extensions && { adapters: ctx.extensions.adapters }),
    });
    const reconciled = await retryPending({ settings: ctx.settings, providers });
    const held = reconciled.filter((e) => e.status === "held");
    const pending = reconciled.filter((e) => e.status === "pending");
    const fields = { reconciled };
    const human =
      reconciled.length === 0
        ? "no pending reconcile lookups"
        : [
            ...reconciled.map(describeReconcile),
            `${pending.length} still pending, ${held.length} new hold(s)`,
          ].join("\n");
    return { exitCode: 0, fields, human };
  },
});
