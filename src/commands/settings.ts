import { terminalCommand } from "../confirm/command.ts";
import { ConfirmationError } from "../approvals.ts";
import type { SettingsConfirmation } from "../approvals.ts";
import { confirmOnGithub } from "../confirm/github.ts";
import { savePending } from "../confirm/pending.ts";
import { describeRequest } from "../confirm/prompt.ts";
import { currentBinding, refusedVariables } from "../env.ts";
import { contextUses, missingConfig } from "./context.ts";
import type { Env } from "../env.ts";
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
  changeFields,
  checkChange,
  editedChange,
  normalChange,
  resolvePacks,
  settingsRequest,
} from "../settings-write.ts";
import type {
  ChangeResult,
  ProposedLimit,
  ProposedStore,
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
    ...(configured.accountIdEnv && {
      accountIdEnv: configured.accountIdEnv,
      accountIdPresent: configured.accountIdPresent,
    }),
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
         any is, no reading is taken). Lists SDK variables and files admitted by each profile or identity.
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
      const missing = missingConfig(ctx);
      const fields = {
        ...(missing && { missingConfig: missing }),
        path: s.path,
        exists: s.exists,
        configDir: s.configDir,
        stateDir: s.stateDir,
      };
      return {
        exitCode: 0,
        fields,
        human: [
          missing?.fix ?? `path: ${where}`,
          `configDir: ${s.configDir}`,
          `stateDir: ${s.stateDir}`,
        ].join("\n"),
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
        ...(s.githubApproval && { githubApproval: s.githubApproval }),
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
    const uses = contextUses(ctx);
    const { storeCredentials } = uses;
    const refused = refusedVariables(s.environment.allow, ctx.env, uses);
    const checks = [];
    for (const configured of providers(ctx)) {
      const billing = configured.provider.billing;
      const limit =
        refused.length > 0
          ? {
              declared: billing.limit !== undefined,
              verified: false,
              mismatch: false,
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
        ...(configured.accountIdEnv && {
          accountIdEnv: configured.accountIdEnv,
          accountIdPresent: configured.accountIdPresent,
        }),
        limit: {
          declared: limit.declared,
          verified: limit.verified,
          mismatch: limit.mismatch,
          reading: limit.reading,
          ...(limit.note !== undefined && { note: limit.note }),
        },
        settle: billing.settle,
        reconcile: billing.reconcile,
      });
    }
    const fields = {
      path: s.path,
      providers: checks,
      environment: { refused, ...(storeCredentials.length && { storeCredentials }) },
    };
    const human = [
      `settings ${where}`,
      ...checks.map(
        (c) =>
          `  ${c.provider} (${c.adapter}, ${c.paid ? "paid" : "free"}): key ${c.keyEnv ?? "none"} ` +
          `${c.keyPresent ? "set" : "not set"}${c.accountIdEnv ? `; account ${c.accountIdEnv} ${c.accountIdPresent ? "set" : "not set"}` : ""}; limit ${c.limit.declared ? "declared" : "not declared"}` +
          `${c.limit.verified ? ", verified" : ""}${c.limit.mismatch ? `, mismatch: ${c.limit.note}` : ""}; settle ${c.settle}; reconcile ${c.reconcile}`,
      ),
      ...storeCredentials.map(
        ({ store, kind, variables, files }) =>
          `  store ${store} (${kind}): variables ${variables.join(", ")}; files ${files.join(", ")}`,
      ),
      refused.length > 0 ? `  refused environment: ${refused.join(", ")}` : "  environment: ok",
    ].join("\n");
    return { exitCode: 0, fields, human };
  },
});

/** One provider's limit as the tool's `limits` argument names it. */
export interface LimitArg {
  provider: string;
  kind: string;
  usd?: number;
  period?: string;
  acceptUnlimited?: boolean;
}

/** One provider's rate as the tool's `rates` argument names it. */
export interface RateArg {
  provider: string;
  usdPerCredit?: number;
}

/** One store as the tool's `stores` argument names it. */
export interface StoreArg {
  name: string;
  uri: string;
  access?: "read" | "read-write";
  auth: ProposedStore["definition"]["auth"];
}

/** The options of `settings change`, which `extensions add` takes too. */
export interface SettingsChangeArgs {
  runUsd?: number;
  dailyUsd?: number;
  workItemUsd?: number;
  /** The absolute path of the FFmpeg executable (audio.ffmpeg). */
  ffmpeg?: string;
  /** The CLI's `--limit`, one per provider: `provider=<id>,kind=<kind>[,usd=...][,period=...]`. */
  limit?: string[];
  /** The tool's limits, one per provider. */
  limits?: LimitArg[];
  /** The CLI's `--rate`, one per provider: `provider=<id>[,usdPerCredit=<usd>]`. */
  rate?: string[];
  /** The tool's rates, one per provider. */
  rates?: RateArg[];
  /** Refused environment variables to add to `environment.allow`. */
  allowEnvironment?: string[];
  acknowledgeHolds?: string[];
  acknowledgeBlobs?: string[];
  extension?: string[];
  extensions?: string[];
  /** The CLI's `--store`, repeatable: `<name>=<JSON definition>`. */
  store?: string[];
  /** The tool's stores. */
  stores?: StoreArg[];
  /** The store `storage.store` names. */
  useStore?: string;
  runsArchive?: "automatic" | "explicit";
}

/** How one `--store` value is written. */
export const STORE_FLAG_FORMAT =
  '<name>=\'{"uri":"<uri>","access":"read-write","auth":{"kind":"<kind>"}}\'';

/** One `--store` value as the store it names; exit 2 for no name or a definition that is not JSON. */
function storeOfFlag(text: string): ProposedStore {
  const bad = (why: string) =>
    new InputError(`--store "${text}" ${why}; write it as ${STORE_FLAG_FORMAT}`);
  const at = text.indexOf("=");
  if (at <= 0) throw bad("names no store");
  let definition: unknown;
  try {
    definition = JSON.parse(text.slice(at + 1));
  } catch {
    throw bad("has a definition that is not JSON");
  }
  if (typeof definition !== "object" || definition === null || Array.isArray(definition))
    throw bad("has a definition that is not a JSON object");
  return { name: text.slice(0, at).trim(), definition: definition as ProposedStore["definition"] };
}

const LIMIT_KEYS = ["provider", "kind", "usd", "period", "acceptUnlimited"] as const;

/** How one `--limit` value is written. */
export const LIMIT_FLAG_FORMAT =
  "provider=<id>,kind=<kind>[,usd=<usd>][,period=<period>][,acceptUnlimited=true]";

/**
 * The `<key>=<value>` parts of one flag value, split at commas, values trimmed; exit 2 for a part
 * with no `=`, a key outside `keys` or a key given twice.
 */
function flagPairs(
  flag: string,
  text: string,
  keys: readonly string[],
  format: string,
): Map<string, string> {
  const bad = (why: string) => new InputError(`${flag} "${text}" ${why}; write it as ${format}`);
  const parts = new Map<string, string>();
  for (const part of text.split(",")) {
    const at = part.indexOf("=");
    const key = (at < 0 ? part : part.slice(0, at)).trim();
    if (at < 0) throw bad(`has "${part}", which names no value`);
    if (!keys.includes(key))
      throw bad(`has the unknown key "${key}" (the keys are ${keys.join(", ")})`);
    if (parts.has(key)) throw bad(`gives ${key} twice`);
    parts.set(key, part.slice(at + 1).trim());
  }
  return parts;
}

/**
 * One `--limit` value as the limit it names; exit 2 for a bad pair (see `flagPairs`), a missing
 * provider or kind, an amount that is not a number or an `acceptUnlimited` that is not true or false.
 */
function limitOfFlag(text: string): LimitArg {
  const bad = (why: string) =>
    new InputError(`--limit "${text}" ${why}; write it as ${LIMIT_FLAG_FORMAT}`);
  const parts = flagPairs("--limit", text, LIMIT_KEYS, LIMIT_FLAG_FORMAT);
  const provider = parts.get("provider");
  const kind = parts.get("kind");
  if (provider === undefined || provider === "") throw bad("names no provider");
  if (kind === undefined || kind === "") throw bad("names no kind");
  const usd = parts.get("usd");
  if (usd !== undefined && (usd === "" || !Number.isFinite(Number(usd))))
    throw bad(`has usd "${usd}", which is not a number`);
  const accept = parts.get("acceptUnlimited");
  if (accept !== undefined && accept !== "true" && accept !== "false")
    throw bad(`has acceptUnlimited "${accept}", which is neither true nor false`);
  const period = parts.get("period");
  return {
    provider,
    kind,
    ...(usd !== undefined && { usd: Number(usd) }),
    ...(period !== undefined && { period }),
    ...(accept !== undefined && { acceptUnlimited: accept === "true" }),
  };
}

/** How one `--rate` value is written. */
export const RATE_FLAG_FORMAT = "provider=<id>[,usdPerCredit=<usd>]";

/** One `--rate` value as the rate it names; exit 2 for another key, no provider or a non-number. */
function rateOfFlag(text: string): RateArg {
  const bad = (why: string) =>
    new InputError(`--rate "${text}" ${why}; write it as ${RATE_FLAG_FORMAT}`);
  const parts = flagPairs("--rate", text, ["provider", "usdPerCredit"], RATE_FLAG_FORMAT);
  const provider = parts.get("provider");
  if (provider === undefined || provider === "") throw bad("names no provider");
  const rate = parts.get("usdPerCredit");
  if (rate !== undefined && (rate === "" || !Number.isFinite(Number(rate))))
    throw bad(`has usdPerCredit "${rate}", which is not a number`);
  return { provider, ...(rate !== undefined && { usdPerCredit: Number(rate) }) };
}

/**
 * The change a call proposes, from its arguments and the extension packages it adds as they
 * resolved: every cap, and one limit per `--limit` (the tool's `limits` entry); exit 2 for a
 * `--limit` value `limitOfFlag` refuses.
 */
export function proposedChange(
  args: SettingsChangeArgs,
  packs: ProposedPack[],
  env?: Env,
): SettingsChange {
  const caps: SettingsChange["caps"] = {};
  for (const field of CAP_FIELDS) if (args[field] !== undefined) caps[field] = args[field];
  const limits = [...(args.limit ?? []).map(limitOfFlag), ...(args.limits ?? [])].map(
    (named): ProposedLimit => ({
      provider: named.provider,
      limit: {
        kind: named.kind as ProviderLimit["kind"],
        ...(named.usd !== undefined && { usd: named.usd }),
        ...(named.period !== undefined && { period: named.period }),
        ...(named.acceptUnlimited !== undefined && { acceptUnlimited: named.acceptUnlimited }),
      },
    }),
  );
  const rates = [...(args.rate ?? []).map(rateOfFlag), ...(args.rates ?? [])].map(
    ({ provider, usdPerCredit }) => ({
      provider,
      ...(usdPerCredit !== undefined && { usdPerCredit }),
    }),
  );
  const stores = [
    ...(args.store ?? []).map(storeOfFlag),
    ...(args.stores ?? []).map(({ name, ...definition }): ProposedStore => ({ name, definition })),
  ];
  return {
    ...(Object.keys(caps).length > 0 && { caps }),
    ...(stores.length > 0 && { stores }),
    ...(args.useStore !== undefined && { useStore: args.useStore }),
    ...(args.ffmpeg !== undefined && { ffmpeg: args.ffmpeg }),
    ...(limits.length > 0 && { limits }),
    ...(rates.length > 0 && { rates }),
    // Each name is bound to its value here, never to one the caller gives.
    ...(args.allowEnvironment !== undefined && {
      allowEnvironment: args.allowEnvironment.map(
        (name) => currentBinding(String(name), env) ?? { name: String(name) },
      ),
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
      /** A person accepted the form, or approved on GitHub, and the change was written. */
      state: "written";
      request: SettingsRequest;
      result: ChangeResult;
      method: "elicitation" | "github";
      unchanged: string[];
    }
  | {
      /** Headless settings: no one can be asked, nothing was written. */
      state: "headless" | "declined" | "pending";
      request: SettingsRequest;
      unchanged: string[];
    };

/**
 * The `error.confirmation` of a settings request that waits on `assetgrove confirm <id>`: the
 * command to run, the field paths that one confirmation writes, and the lines the person will read.
 */
export function settingsConfirmation(request: SettingsRequest): SettingsConfirmation {
  return {
    kind: "settings",
    id: request.id,
    summary: request.summary,
    confirmCommand: terminalCommand(request.id),
    fields: changeFields(request.body.change),
    request: request.details,
    change: request.body.change,
  };
}

/**
 * Proposes the change `args` and the resolved `packs` make as one request, and asks a person: an
 * MCP form writes what they accept; with no form the request is saved to
 * `<stateDir>/pending/<id>.json` for `assetgrove confirm <id>` (state `pending`), and with
 * `githubApproval` set a person's approval on GitHub writes it as proposed. Headless settings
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
  const proposedIn = {
    ...(ctx.env && { env: ctx.env }),
    ...(ctx.extensions && { adapters: ctx.extensions.adapters }),
  };
  const change = proposedChange(
    args,
    packs.filter((p) => !listed.has(p.package)),
    ctx.env,
  );
  if (args.runsArchive !== undefined) {
    const use = settings.storage?.runs?.use;
    if (!use) throw new InputError("select a storage.runs store first");
    const store =
      change.stores?.find((s) => s.name === use)?.definition ?? settings.storage!.stores[use]!;
    change.runsArchive = { mode: args.runsArchive, use, uri: store.uri };
  }
  if (unchanged.length > 0 && Object.keys(normalChange(change)).length === 0)
    return {
      state: "unchanged",
      request: undefined,
      result: { path: settings.path, written: [], notWritten: [], unchanged },
      method: null,
      unchanged,
    };
  checkChange(change, settings, proposedIn);
  const request = settingsRequest(settings.path, change);
  if (settings.mode === "headless") return { state: "headless", request, unchanged };
  const prompt = ctx.prompt;
  if (prompt?.method === "elicitation" && prompt.edit) {
    const content = await prompt.edit(request);
    if (content === undefined) return { state: "declined", request, unchanged };
    const accepted = editedChange(request.body.change, content);
    const channel = prompt.recordFields?.(request);
    const result = await applySettingsChange(
      settings,
      accepted,
      {
        method: "elicitation",
        ...(channel?.client !== undefined && { client: channel.client }),
      },
      process.cwd(),
      proposedIn,
    );
    return {
      state: "written",
      request,
      result: { ...result, unchanged: [...unchanged, ...result.unchanged] },
      method: "elicitation",
      unchanged,
    };
  }
  await savePending(settings.stateDir, request);
  if (settings.githubApproval !== undefined) {
    const github = await confirmOnGithub(
      request,
      settings.githubApproval,
      settingsConfirmation(request),
      settings.stateDir,
    );
    const result = await applySettingsChange(settings, request.body.change, {
      method: "github",
      approver: github.approver,
      url: github.url,
    });
    return {
      state: "written",
      request,
      result: { ...result, unchanged: [...unchanged, ...result.unchanged] },
      method: "github",
      unchanged,
    };
  }
  return { state: "pending", request, unchanged };
}

function changeOutcome(result: ChangeResult, method: string | null, id: string | null): Outcome {
  const human = [
    result.written.length > 0
      ? `wrote ${result.written.join(", ")} to ${result.path} (confirmed by ${method})`
      : `wrote nothing to ${result.path}`,
    ...result.notWritten.map((n) => `  not written: ${n.field}: ${n.reason}`),
    ...result.unchanged.map((name) =>
      name.startsWith("storage.")
        ? `  unchanged: ${name} already holds this value`
        : `  unchanged: extensions already lists ${name}`,
    ),
  ].join("\n");
  return { exitCode: 0, fields: { id, method, ...result }, human };
}

export const settingsChangeCommand = defineCommand<SettingsChangeArgs>({
  name: "settings change",
  tool: "settings_change",
  summary:
    "propose caps, the FFmpeg path, provider limits and rates, allowed environment variables, hold or file acknowledgements or extension packs for a person to confirm once",
  details: `Proposes a change to the developer settings that only a person's confirmation writes,
all of it in one confirmation: the caps (--run-usd, --daily-usd, --work-item-usd), the FFmpeg executable (--ffmpeg <absolute path>, written to
audio.ffmpeg), a limit for
each provider named (--limit ${LIMIT_FLAG_FORMAT},
repeatable, one per provider; the tool's limits argument, a list of {provider, kind, usd?,
period?, acceptUnlimited?}), a USD price per credit for each provider named (--rate ${RATE_FLAG_FORMAT},
repeatable; the tool's rates argument, a list of {provider, usdPerCredit?}; a rate with no value stays
unset and the provider's spend is reported in credits; the form field is rate<N>UsdPerCredit and may
be left blank, written as providers.<id>.usdPerCredit), refused environment variables to allow (--allow-environment <name>, written
to environment.allow bound to the value each has here, as the form shows it: a URL without
credentials or query, a file's path and sha256, a secret's sha256; a different value is refused
again; only a variable refused here now can be named), spend holds to acknowledge
(--acknowledge-holds), Git blob ids of
files whose key-named assignments are not live keys (--acknowledge-blobs, written to
keyGuard.acknowledgedBlobs) and extension packages to add to the extensions list (--extension
<package>, repeatable; the tool's extensions argument), named stores (--store ${STORE_FLAG_FORMAT},
repeatable; the tool's stores argument, a list of {name, uri, access?, auth}; written whole to
storage.stores.<name>; auth is {kind,env?}, with variable names only in env. Use key (or keys) or profile for s3:, accountKey or sas for az:, serviceAccount for gs:, identity for any of these clouds, {kind:"local"} for file:, {kind:"git"} for git: or {kind:"none"} or {kind:"anonymous"} (public reads only) for https:) and the store to use
(--use-store <name>, written to storage.store as {"use": name}; a store in the settings or in this
change). --runs-archive automatic|explicit (tool runsArchive) controls uploads to the selected
storage.runs store. Automatic uploads include private prompts and rejected candidates.
Each package must resolve from the project
(the current directory) and declare an api and core peer range this Assetgrove loads; the
confirmation names it with the version that resolved, and a package already listed is reported
unchanged and not written again.

The confirmation shows each store as its name, URI (a password removed), access, auth kind and
variable names, and the form shows them with no field to edit: a person accepts or declines. An agent
cannot name or change a store: delegation never answers a settings change. Each store and the choice
is written whole with its own confirmedBy entry (storage.stores.<name>, storage.store), and a value the
file already holds is reported unchanged.

The confirmation names each cap and each provider with its limit's amount, kind and period in
words, one line per field path. The request's id is the digest of the whole change (every cap,
and every provider with its kind, amount, period and acceptUnlimited; limits in order of provider
id), so a confirmation covers exactly those fields and values: a change with one added, removed
or altered is another request. An MCP client with form elicitation shows the person a form with
the proposed values filled in (per limit, in that order, limit<N>Kind, limit<N>AcceptUnlimited
and, for a limit proposed with one, limit<N>Usd and limit<N>Period); on accept the values the
person submitted are written. Without one it exits 8 confirmation_required, the request saved to
<stateDir>/pending/<id>.json, and \`assetgrove confirm <id>\` at a terminal writes it (method
terminal); error.confirmation holds that command (confirmCommand), the field paths it writes
(fields), the lines the person will read (request) and the change as values (change). Headless settings exit 8
confirmation_required and write nothing. Declining exits 8 confirmation_declined.

One confirmation writes every field in one write of the file, or none when any is refused. It
writes only those fields and a confirmedBy entry per field path (caps.<field> per cap, audio.ffmpeg,
providers.<id>.limit per provider, environment.allow, extensions.<package> per package added); every other byte of
the file stays as it was. A limit for a core adapter id with no provider entry creates the entry
with only limit. Kind unlimited is written only with acceptUnlimited true; without it that limit
is listed under notWritten, as the confirmation said. With no settings file, a write creates one;
the result names its path.

Exits 2, before anything is asked, for an --ffmpeg that is not the absolute path of an existing file, a --limit not written as above, two limits naming one
provider, an amount that would print with an exponent (1e21 and over, or under 0.000001), a
period that is not one word of 1 to 40 letters, digits, hyphens or underscores starting with a
letter or digit (any other is a hand edit of the file), a shown value holding a control character,
a provider that is neither in the
settings nor a core adapter id, a hold id <stateDir>/holds.jsonl does not list, a blob id that is
not 40 or 64 hex digits, a store whose name is not word characters or whose definition has no auth, an auth the URI's scheme does not take or any other key, a --use-store naming no store, a variable to allow that is not a refused one, or a package that does not resolve or whose api core does not load.`,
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
      ffmpeg: {
        type: "string",
        description:
          "the proposed absolute path of the FFmpeg executable (audio.ffmpeg); it must be an existing file",
        placeholder: "<path>",
      },
      limit: {
        type: "array",
        items: { type: "string" },
        description: `one provider's proposed limit, as ${LIMIT_FLAG_FORMAT}; repeatable, one per provider. provider is a settings entry or a core adapter id (which creates an entry holding only the limit); kind is ${LIMIT_KINDS.join(", ")}`,
        placeholder: "<provider=id,kind=kind,...>",
        cliOnly: true,
      },
      rate: {
        type: "array",
        items: { type: "string" },
        description: `one provider's USD price of a credit, as ${RATE_FLAG_FORMAT}; repeatable, one per provider. Without usdPerCredit the person is asked once and may leave it unset, so spend is reported in credits`,
        placeholder: "<provider=id,usdPerCredit=usd>",
        cliOnly: true,
      },
      rates: {
        type: "array",
        description:
          "the proposed rates, one entry per provider: {provider, usdPerCredit?}; with no usdPerCredit the form asks the person, who may leave it blank; one confirmation writes them all",
        items: {
          type: "object",
          properties: {
            provider: {
              type: "string",
              description: "the provider id: a settings entry, or a core adapter id",
            },
            usdPerCredit: {
              type: "number",
              description: "the USD price of one credit, above 0",
              minimum: 0.000001,
            },
          },
          required: ["provider"],
          additionalProperties: false,
        },
        toolOnly: true,
      },
      limits: {
        type: "array",
        description:
          "the proposed limits, one entry per provider: {provider, kind, usd?, period?, acceptUnlimited?}; one confirmation writes them all",
        items: {
          type: "object",
          properties: {
            provider: {
              type: "string",
              description:
                "the provider id: a settings entry, or a core adapter id (which creates an entry holding only the limit)",
            },
            kind: { type: "string", description: `the limit's kind: ${LIMIT_KINDS.join(", ")}` },
            usd: { type: "number", description: "the limit in USD", minimum: 0 },
            period: {
              type: "string",
              description: "the period the limit resets on, for example monthly",
            },
            acceptUnlimited: {
              type: "boolean",
              description: 'accept a key with no limit; kind "unlimited" is written only with it',
            },
          },
          required: ["provider", "kind"],
          additionalProperties: false,
        },
        toolOnly: true,
      },
      allowEnvironment: {
        type: "array",
        items: { type: "string" },
        description:
          "refused environment variables to allow (environment.allow), each bound to the value it has in this server's environment, such as a proxy and its NODE_EXTRA_CA_CERTS; only a variable refused here now; a refusal's error.fix gives them",
        placeholder: "<variable>",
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
      store: {
        type: "array",
        items: { type: "string" },
        description: `a named store as ${STORE_FLAG_FORMAT}; repeatable`,
        placeholder: "<name=json>",
        cliOnly: true,
      },
      stores: {
        type: "array",
        description:
          "the stores to name, one entry each: {name, uri, access?, auth}; auth is {kind, env?} where env holds only variable names; one confirmation writes them all",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "the store's name: word characters" },
            uri: { type: "string", description: "the store's URI, such as s3://bucket/prefix" },
            access: { type: "string", description: "read or read-write (the default)" },
            auth: {
              type: "object",
              description:
                'the one credential source: key (or keys) or profile for s3, accountKey or sas for az, serviceAccount for gs, identity for any cloud, {kind:"local"} for file, {kind:"git"} for git, {kind:"none"} or {kind:"anonymous"} (public reads only) for https',
            },
          },
          required: ["name", "uri", "auth"],
          additionalProperties: false,
        },
        toolOnly: true,
      },
      runsArchive: {
        type: "string",
        description:
          "archive runs as candidates are staged (automatic) or only with runs push (explicit)",
        placeholder: "<automatic|explicit>",
      },
      useStore: {
        type: "string",
        description:
          "the name of the store to use (storage.store); one of the settings' or this change's",
        placeholder: "<name>",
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
          {
            id: request.id,
            kind: request.kind,
            request: request.details,
            change: request.body.change,
            written: [],
            unchanged,
          },
          describeRequest(request),
        );
      case "declined":
        throw new ConfirmationError(
          "confirmation_declined",
          `the settings change ${request.id} was declined`,
        );
      case "pending": {
        const confirmation = settingsConfirmation(request);
        throw new ConfirmationError(
          "confirmation_required",
          `${request.summary} needs a person's confirmation; run: ${confirmation.confirmCommand}${unchanged.length > 0 ? ` (unchanged, already listed: ${unchanged.join(", ")})` : ""}`,
          confirmation,
        );
      }
    }
  },
});
