import { ConfirmationError } from "../approvals.ts";
import type { SettingsConfirmation } from "../approvals.ts";
import { savePending } from "../confirm/pending.ts";
import { describeRequest } from "../confirm/prompt.ts";
import { envUses, refusedVariables } from "../env.ts";
import { InputError } from "../errors.ts";
import { checkLimit } from "../limits.ts";
import { defaultRoutePrices } from "../prices.ts";
import { createProviders } from "../providers/adapter.ts";
import type { ConfiguredProvider } from "../providers/adapter.ts";
import { LIMIT_KINDS } from "../settings.ts";
import type { ProviderLimit } from "../settings.ts";
import {
  CAP_FIELDS,
  applySettingsChange,
  checkChange,
  editedChange,
  normalChange,
  resolvePacks,
  settingsRequest,
} from "../settings-write.ts";
import type {
  ChangeResult,
  ProposedPack,
  SettingsChange,
  SettingsRequest,
} from "../settings-write.ts";
import { refusal } from "./result.ts";
import { defineCommand } from "./types.ts";
import type { Outcome, RunContext } from "./types.ts";

interface SettingsArgs {
  action?: string;
}

const ACTIONS = ["path", "show", "check"] as const;

/** One provider as `settings show` lists it: its entry, its adapter and whether its key is set. */
function shown(configured: ConfiguredProvider) {
  return {
    ...configured.settings,
    adapter: configured.adapter.id,
    keyEnv: configured.keyEnv ?? null,
    keyPresent: configured.keyPresent,
  };
}

function providers(ctx: RunContext): ConfiguredProvider[] {
  return createProviders(ctx.settings, {
    ...(ctx.env && { env: ctx.env }),
    ...(ctx.extensions && { adapters: ctx.extensions.adapters }),
  });
}

/**
 * Each listed pack's settings as core hands them to it (defaults filled), by package name; the
 * blocks as written when the extensions are not loaded.
 */
function extensionSettings(ctx: RunContext): Record<string, Record<string, unknown>> {
  const loaded = ctx.extensions?.packSettings;
  if (loaded === undefined) return ctx.settings.extensionSettings;
  return Object.fromEntries(
    ctx.settings.extensions.flatMap((name) => {
      const settings = loaded.get(name);
      return settings === undefined ? [] : [[name, { ...settings }]];
    }),
  );
}

export const settingsCommand = defineCommand<SettingsArgs>({
  name: "settings",
  tool: "settings",
  summary: "print where the developer settings are, what they hold, or check them",
  details: `Actions (the settings tool takes the action as its action argument):
  path   the settings file and whether it exists, the config and state directories
  show   the settings with every default filled; per provider the key variable's name and
         whether it is set, never a key; per listed pack its settings with the pack's defaults;
         prices lists each default route's price (unit, list price, reservation, date), read
         from core's route table, without a key
  check  per provider: key present, limit declared and verified against the provider's reading,
         where a call's cost comes from (settle: reported or declared), whether it can be looked
         up later (reconcile: lookup or unavailable); and the environment variables refused (when
         any is, no reading is taken)
Read-only: never writes the settings; settings change proposes a change for a person to confirm.`,
  input: {
    type: "object",
    properties: {
      action: {
        type: "string",
        description: "path, show or check",
        placeholder: "<path|show|check>",
      },
    },
    additionalProperties: false,
  },
  positionals: [{ name: "action" }],
  effect: { readOnly: true, spends: "never", writes: "none" },
  async run(args, ctx) {
    const action = args.action;
    if (action === undefined || !(ACTIONS as readonly string[]).includes(action))
      throw new InputError(`settings requires ${ACTIONS.join(", ")}`);
    const s = ctx.settings;
    const where = `${s.path}${s.exists ? "" : " (no file: defaults apply)"}`;
    if (action === "path") {
      const fields = {
        path: s.path,
        exists: s.exists,
        configDir: s.configDir,
        stateDir: s.stateDir,
      };
      return {
        exitCode: 0,
        fields,
        human: [`path: ${where}`, `configDir: ${s.configDir}`, `stateDir: ${s.stateDir}`].join(
          "\n",
        ),
      };
    }
    if (action === "show") {
      const settings = {
        path: s.path,
        exists: s.exists,
        configDir: s.configDir,
        stateDir: s.stateDir,
        mode: s.mode,
        ...(s.headless && { headless: s.headless }),
        ...(s.delegation && { delegation: s.delegation }),
        caps: s.caps,
        providers: Object.fromEntries(providers(ctx).map((p) => [p.id, shown(p)])),
        roles: s.roles,
        routes: s.routes,
        extensions: s.extensions,
        extensionSettings: extensionSettings(ctx),
        environment: s.environment,
        reconcile: s.reconcile,
        spend: s.spend,
        commands: s.commands,
        promptPolicy: s.promptPolicy,
        confirmedBy: s.confirmedBy,
      };
      const fields = {
        settings,
        prices: defaultRoutePrices(),
      };
      return { exitCode: 0, fields, human: JSON.stringify(fields, null, 2) };
    }
    // A refused environment could redirect the key a reading sends, so nothing is read.
    const refused = refusedVariables(s.environment.allow, ctx.env, envUses(s));
    const checks = [];
    for (const configured of providers(ctx)) {
      const billing = configured.provider.billing;
      const limit =
        refused.length > 0
          ? {
              declared: billing.limit !== undefined,
              verified: false,
              reading: null,
              note: "not read: the environment is refused",
            }
          : await checkLimit(billing);
      checks.push({
        provider: configured.id,
        adapter: configured.adapter.id,
        paid: billing.paid,
        keyEnv: configured.keyEnv ?? null,
        keyPresent: configured.keyPresent,
        limit: {
          declared: limit.declared,
          verified: limit.verified,
          reading: limit.reading,
          ...(limit.note !== undefined && { note: limit.note }),
        },
        settle: billing.settle,
        reconcile: billing.reconcile,
      });
    }
    const fields = { path: s.path, providers: checks, environment: { refused } };
    const human = [
      `settings ${where}`,
      ...checks.map(
        (c) =>
          `  ${c.provider} (${c.adapter}, ${c.paid ? "paid" : "free"}): key ${c.keyEnv ?? "none"} ` +
          `${c.keyPresent ? "set" : "not set"}; limit ${c.limit.declared ? "declared" : "not declared"}` +
          `${c.limit.verified ? ", verified" : ""}; settle ${c.settle}; reconcile ${c.reconcile}`,
      ),
      refused.length > 0 ? `  refused environment: ${refused.join(", ")}` : "  environment: ok",
    ].join("\n");
    return { exitCode: 0, fields, human };
  },
});

/** The options of `settings change`, which `extensions add` takes too. */
export interface SettingsChangeArgs {
  runUsd?: number;
  dailyUsd?: number;
  workItemUsd?: number;
  provider?: string;
  limitKind?: string;
  limitUsd?: number;
  limitPeriod?: string;
  acceptUnlimited?: boolean;
  acknowledgeHolds?: string[];
  acknowledgeBlobs?: string[];
  extension?: string[];
  extensions?: string[];
}

/**
 * The change a call proposes, from its flat arguments and the extension packages it adds as they
 * resolved; exit 2 for a limit field with no provider.
 */
export function proposedChange(args: SettingsChangeArgs, packs: ProposedPack[]): SettingsChange {
  const caps: SettingsChange["caps"] = {};
  for (const field of CAP_FIELDS) if (args[field] !== undefined) caps[field] = args[field];
  const limitFields = [args.limitKind, args.limitUsd, args.limitPeriod, args.acceptUnlimited];
  if (args.provider === undefined && limitFields.some((v) => v !== undefined))
    throw new InputError("a limit needs --provider <id>: the provider whose limit it is");
  if (args.provider !== undefined && args.limitKind === undefined)
    throw new InputError("--provider needs --limit-kind: the kind of limit its key carries");
  return {
    ...(Object.keys(caps).length > 0 && { caps }),
    ...(args.provider !== undefined && {
      limit: {
        provider: args.provider,
        limit: {
          kind: args.limitKind as ProviderLimit["kind"],
          ...(args.limitUsd !== undefined && { usd: args.limitUsd }),
          ...(args.limitPeriod !== undefined && { period: args.limitPeriod }),
          ...(args.acceptUnlimited !== undefined && { acceptUnlimited: args.acceptUnlimited }),
        },
      },
    }),
    ...(args.acknowledgeHolds !== undefined && { acknowledgeHolds: args.acknowledgeHolds }),
    ...(args.acknowledgeBlobs !== undefined && { acknowledgeBlobs: args.acknowledgeBlobs }),
    ...(packs.length > 0 && { extensions: packs }),
  };
}

/** What proposing a settings change came to. */
export type Proposal =
  | {
      /** Every proposed package is listed already and nothing else was proposed. */
      state: "unchanged";
      request: undefined;
      result: ChangeResult;
      method: null;
      unchanged: string[];
    }
  | {
      /** A person accepted the form and the change was written. */
      state: "written";
      request: SettingsRequest;
      result: ChangeResult;
      method: "elicitation";
      unchanged: string[];
    }
  | {
      /** Headless settings: no one can be asked, nothing was written. */
      state: "headless" | "declined" | "pending";
      request: SettingsRequest;
      unchanged: string[];
    };

/** The `error.confirmation` of a settings request that waits on `assetgrove confirm <id>`. */
export function settingsConfirmation(request: SettingsRequest): SettingsConfirmation {
  return {
    kind: "settings",
    id: request.id,
    summary: request.summary,
    confirmCommand: `assetgrove confirm ${request.id}`,
  };
}

/**
 * Proposes the change `args` and the resolved `packs` make as one request, and asks a person: an
 * MCP form writes what they accept; with no form the request is saved to
 * `<stateDir>/pending/<id>.json` for `assetgrove confirm <id>` (state `pending`). Headless settings
 * write nothing. A package `extensions` already lists is reported unchanged. Exit 2 for a change
 * `checkChange` refuses, before anything is asked.
 */
export async function proposeSettingsChange(
  args: SettingsChangeArgs,
  packs: ProposedPack[],
  ctx: RunContext,
): Promise<Proposal> {
  const settings = ctx.settings;
  const listed = new Set(settings.extensions);
  const unchanged = packs.filter((p) => listed.has(p.package)).map((p) => p.package);
  const change = proposedChange(
    args,
    packs.filter((p) => !listed.has(p.package)),
  );
  if (unchanged.length > 0 && Object.keys(normalChange(change)).length === 0)
    return {
      state: "unchanged",
      request: undefined,
      result: { path: settings.path, written: [], notWritten: [], unchanged },
      method: null,
      unchanged,
    };
  checkChange(change, settings);
  const request = settingsRequest(settings.path, change);
  if (settings.mode === "headless") return { state: "headless", request, unchanged };
  const prompt = ctx.prompt;
  if (prompt?.method === "elicitation" && prompt.edit) {
    const content = await prompt.edit(request);
    if (content === undefined) return { state: "declined", request, unchanged };
    const accepted = editedChange(request.body.change, content);
    const channel = prompt.recordFields?.(request);
    const result = await applySettingsChange(settings, accepted, {
      method: "elicitation",
      ...(channel?.client !== undefined && { client: channel.client }),
    });
    return {
      state: "written",
      request,
      result: { ...result, unchanged: [...unchanged, ...result.unchanged] },
      method: "elicitation",
      unchanged,
    };
  }
  await savePending(settings.stateDir, request);
  return { state: "pending", request, unchanged };
}

function changeOutcome(result: ChangeResult, method: string | null, id: string | null): Outcome {
  const human = [
    result.written.length > 0
      ? `wrote ${result.written.join(", ")} to ${result.path} (confirmed by ${method})`
      : `wrote nothing to ${result.path}`,
    ...result.notWritten.map((n) => `  not written: ${n.field}: ${n.reason}`),
    ...result.unchanged.map((name) => `  unchanged: extensions already lists ${name}`),
  ].join("\n");
  return { exitCode: 0, fields: { id, method, ...result }, human };
}

export const settingsChangeCommand = defineCommand<SettingsChangeArgs>({
  name: "settings change",
  tool: "settings_change",
  summary:
    "propose caps, a provider limit, hold or file acknowledgements or extension packs for a person to confirm",
  details: `Proposes a change to the developer settings that only a person's confirmation writes:
the caps (--run-usd, --daily-usd, --work-item-usd), one provider's limit (--provider with
--limit-kind, --limit-usd, --limit-period and --accept-unlimited) and spend holds to acknowledge
(--acknowledge-holds) and Git blob ids of files whose key-named assignments are not live keys
(--acknowledge-blobs, written to keyGuard.acknowledgedBlobs) and extension packages to add to the
extensions list (--extension <package>, repeatable; the tool's extensions argument). Each package
must resolve from the project (the current directory) and declare an api and core peer range this
Assetgrove loads; the confirmation names it with the version that resolved, and a package already
listed is reported unchanged and not written again. An MCP client with form elicitation shows the person a form with the
proposed values filled in; on accept the values the person submitted are written. Without one it
exits 8 confirmation_required, the request saved to <stateDir>/pending/<id>.json, and
\`assetgrove confirm <id>\` at a terminal writes it (method terminal). Writes only those fields and
a confirmedBy entry per field path (extensions.<package> per package added); every other byte of the file stays as it was. A limit for a
core adapter id with no provider entry creates the entry with only limit. Kind unlimited is written
only with acceptUnlimited true. Headless settings exit 8 confirmation_required and write nothing.
Exits 2 for a provider that is neither in the settings nor a core adapter id, a hold id
<stateDir>/holds.jsonl does not list, a blob id that is not 40 or 64 hex digits, or a package that
does not resolve or whose api core does not load, before anything is asked. Declining exits 8
confirmation_declined. With no settings file, a write creates one; the result names its path.`,
  input: {
    type: "object",
    properties: {
      runUsd: {
        type: "number",
        description: "the proposed run cap (caps.runUsd), USD",
        minimum: 0,
      },
      dailyUsd: {
        type: "number",
        description: "the proposed daily cap (caps.dailyUsd), USD",
        minimum: 0,
      },
      workItemUsd: {
        type: "number",
        description: "the proposed work-item cap (caps.workItemUsd), USD",
        minimum: 0,
      },
      provider: {
        type: "string",
        description:
          "the provider id whose limit is proposed: a settings entry, or a core adapter id (which creates an entry holding only the limit)",
        placeholder: "<id>",
      },
      limitKind: {
        type: "string",
        description: `the limit's kind: ${LIMIT_KINDS.join(", ")}`,
        placeholder: "<kind>",
      },
      limitUsd: { type: "number", description: "the limit in USD", minimum: 0 },
      limitPeriod: {
        type: "string",
        description: "the period the limit resets on, for example monthly",
        placeholder: "<period>",
      },
      acceptUnlimited: {
        type: "boolean",
        description: 'accept a key with no limit; kind "unlimited" is written only with it',
      },
      acknowledgeHolds: {
        type: "array",
        items: { type: "string" },
        description: "the spend hold ids to acknowledge (spend.acknowledgedHolds)",
        placeholder: "<hold>",
      },
      acknowledgeBlobs: {
        type: "array",
        items: { type: "string" },
        description:
          "the Git blob ids of tracked files whose key-named assignments are not live keys (keyGuard.acknowledgedBlobs)",
        placeholder: "<blob>",
      },
      extension: {
        type: "array",
        items: { type: "string" },
        description:
          "an extension package to add to the extensions list, resolved from the project; repeatable",
        placeholder: "<package>",
        cliOnly: true,
      },
      extensions: {
        type: "array",
        items: { type: "string" },
        description:
          "the extension packages to add to the extensions list, each resolved from the project",
        toolOnly: true,
      },
    },
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "settings" },
  confirm: "settings",
  async run(args, ctx) {
    // Every package is checked from the project before anything is asked; none is imported.
    const packs = resolvePacks(
      [...(args.extension ?? []), ...(args.extensions ?? [])],
      process.cwd(),
    );
    const proposal = await proposeSettingsChange(args, packs, ctx);
    const unchanged = proposal.unchanged;
    if (proposal.state === "unchanged" || proposal.state === "written")
      return changeOutcome(proposal.result, proposal.method, proposal.request?.id ?? null);
    const request = proposal.request;
    switch (proposal.state) {
      case "headless":
        return refusal(
          "confirmation_required",
          "headless settings cannot change the developer settings: a person runs settings change with attended settings",
          { id: request.id, kind: request.kind, request: request.details, written: [], unchanged },
          describeRequest(request),
        );
      case "declined":
        throw new ConfirmationError(
          "confirmation_declined",
          `the settings change ${request.id} was declined`,
        );
      case "pending":
        throw new ConfirmationError(
          "confirmation_required",
          `${request.summary} needs a person's confirmation; run: assetgrove confirm ${request.id}${unchanged.length > 0 ? ` (unchanged, already listed: ${unchanged.join(", ")})` : ""}`,
          settingsConfirmation(request),
        );
    }
  },
});
