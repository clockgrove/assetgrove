/**
 * The one writer of the developer settings (design sections 2 and 7): `settings change` proposes
 * caps, each provider's limit, allowed environment variables, hold acknowledgements and extension
 * packages, a person confirms them
 * all at once, and `applySettingsChange` edits the file in place with `jsonc-parser`, changing only
 * those fields and one `confirmedBy` entry per field path, so every other byte stays as it was. A
 * limit for a core adapter id with no provider entry creates the entry with only `limit`.
 */
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { applyEdits, findNodeAtLocation, format, modify, parse, parseTree } from "jsonc-parser";
import type { FormattingOptions } from "jsonc-parser";
import { digestOf } from "./confirm/records.ts";
import { dollars, formLines } from "./confirm/prompt.ts";
import type { ConfirmRequest } from "./confirm/prompt.ts";
import {
  REFUSED_VARIABLES,
  bindingProblem,
  bindingWords,
  currentBinding,
  envUses,
  loopbackProxy,
  refusedVariables,
  withConfigOverride,
} from "./env.ts";
import type { AllowedVariable, Env } from "./env.ts";
import { InputError } from "./errors.ts";
import { ExtensionError } from "./extensions/errors.ts";
import { loadExtensions, proposedPack } from "./extensions/registry.ts";
import { formatLine } from "./formats.ts";
import { adapterOf, CORE_ADAPTERS, createProvider, holdsKey } from "./providers/adapter.ts";
import type { ProviderAdapter } from "./providers/adapter.ts";
import { archiveReceipt, LIMIT_KINDS, loadSettings } from "./settings.ts";
import type { ProviderLimit, Settings } from "./settings.ts";
import { readHolds } from "./spend.ts";
import { redactAddress } from "./git-store.ts";
import { archiveTarget, storageSettingsSchema } from "./storage.ts";
import type { StoreAuth } from "./storage.ts";
import { isDeepStrictEqual } from "node:util";

const FORMAT = formatLine("settings");

export const CAP_FIELDS = ["runUsd", "dailyUsd", "workItemUsd"] as const;
export type CapField = (typeof CAP_FIELDS)[number];

/** An extension package a change adds to `extensions`, with the version it resolved to. */
export interface ProposedPack {
  package: string;
  version: string | null;
}

/** One provider's limit as a change proposes it. */
export interface ProposedLimit {
  provider: string;
  limit: ProviderLimit;
}

/** A named store as a change proposes it: the whole definition `storage.stores.<name>` holds. */
export interface ProposedStore {
  name: string;
  definition: { uri: string; access?: "read" | "read-write"; auth: StoreAuth };
}

/** One provider's USD price of a credit as a change proposes it; none leaves it unset. */
export interface ProposedRate {
  provider: string;
  usdPerCredit?: number;
}

/**
 * What a person is asked to write: caps, a limit for each provider named (one per provider), hold
 * acknowledgements, the extension packages to add to `extensions` and the refused environment
 * variables to add to `environment.allow`, each bound to the value it has where the change is
 * proposed.
 */
export interface SettingsChange {
  caps?: Partial<Record<CapField, number>>;
  /** The absolute path of the FFmpeg executable, written to `audio.ffmpeg`. */
  ffmpeg?: string;
  limits?: ProposedLimit[];
  rates?: ProposedRate[];
  allowEnvironment?: AllowedVariable[];
  acknowledgeHolds?: string[];
  acknowledgeBlobs?: string[];
  extensions?: ProposedPack[];
  /** Named stores to write to `storage.stores`. */
  stores?: ProposedStore[];
  /** The store `storage.store` names (`{ use }`): one the settings hold or this change defines. */
  useStore?: string;
  runsArchive?: { mode: "automatic" | "explicit"; use: string; uri: string };
}

/** How a change was confirmed, as each `confirmedBy` entry records it. */
export interface ChangeConfirmation {
  method: "elicitation" | "terminal" | "github";
  client?: string;
  /** For method `github`: the approving login and their comment's URL. */
  approver?: string;
  url?: string;
}

/** A settings request: its body (the settings file and the change) hashes to its id. */
export interface SettingsRequest extends ConfirmRequest {
  kind: "settings";
  body: { command: "settings change"; settings: string; change: SettingsChange };
}

/**
 * What writing a change did: the field paths written, the ones left out with why, and the
 * proposed extension packages `extensions` already listed, which are not written again.
 */
export interface ChangeResult {
  path: string;
  written: string[];
  notWritten: Array<{ field: string; reason: string }>;
  unchanged: string[];
}

/**
 * An amount a change may carry: a number of USD, 0 or more, that prints as plain digits. One
 * that prints with an exponent (1e21 and over, or under 0.000001) is refused: a person could read
 * `$1e+21` as one dollar.
 */
const usd = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && !String(value).includes("e");
const USD_RULE = "a number of USD from 0 to under 1e21, and 0.000001 or more when not 0";

/** An amount as a person reads it: the digits that are written, the whole part grouped in threes. */
function amountWords(value: number): string {
  const [whole, fraction] = String(value).split(".");
  const grouped = whole!.replace(/\B(?=(\d{3})+$)/g, ",");
  return `$${grouped}${fraction !== undefined ? `.${fraction}` : ""}`;
}

/** Control and format characters (line breaks, escapes, direction overrides): never in shown text. */
const UNSHOWABLE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
/** A period a change may carry: one plain word, such as `monthly` or `30-days`. */
const PERIOD = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

/**
 * Refuses (exit 2) limits a confirmation could not show as one true line each: two for one
 * provider, or a period that is not one plain word. A period is free text a caller gives that a
 * person then reads inside the limit's line, where spaced words could contradict the kind or the
 * amount beside it. (A period of any other form is a hand edit of the file.)
 */
function checkShownLimits(limits: readonly ProposedLimit[]): void {
  const seen = new Set<string>();
  for (const { provider, limit } of limits) {
    if (typeof provider !== "string" || provider.trim() === "")
      throw new InputError("each limit must name a provider id");
    if (seen.has(provider))
      throw new InputError(`two limits name provider "${provider}": give one limit per provider`);
    seen.add(provider);
    if (
      limit.period !== undefined &&
      (typeof limit.period !== "string" || !PERIOD.test(limit.period))
    )
      throw new InputError(
        `the limit of provider "${provider}": period must be one word of 1 to 40 letters, digits, hyphens or underscores, starting with a letter or digit, such as monthly`,
      );
  }
}

/**
 * Refuses (exit 2) a request any of whose shown lines holds a control or format character: an
 * escape sequence or line break in one value (a provider id, a package's version from its
 * package.json) could erase or redraw the other lines before the person answers.
 */
function checkShownLines(details: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(details)) {
    if (UNSHOWABLE.test(name) || UNSHOWABLE.test(typeof value === "string" ? value : ""))
      throw new InputError(
        `the settings change cannot be shown for confirmation: ${JSON.stringify(name)} holds a control character (${JSON.stringify(value)})`,
      );
  }
}

/**
 * Refuses (exit 2 `invalid_input`) a change that proposes nothing, a negative cap, a limit kind
 * that is not one of `LIMIT_KINDS`, two limits for one provider, a provider id that is neither in
 * the settings nor a core adapter id, a hold id `<stateDir>/holds.jsonl` does not list, or an
 * allowance `checkAllow` refuses (against the environment `proposedIn` names, when given).
 */
export function checkChange(
  change: SettingsChange,
  settings: Pick<Settings, "providers" | "stateDir" | "environment"> & {
    storage?: { runs?: unknown; stores: Record<string, unknown> };
  },
  proposedIn?: ProposedIn,
): void {
  const caps = Object.entries(change.caps ?? {});
  const holds = change.acknowledgeHolds ?? [];
  const blobs = change.acknowledgeBlobs ?? [];
  const packs = change.extensions ?? [];
  const limits = change.limits ?? [];
  const rates = change.rates ?? [];
  const allow = change.allowEnvironment ?? [];
  if (
    caps.length === 0 &&
    change.ffmpeg === undefined &&
    limits.length === 0 &&
    rates.length === 0 &&
    allow.length === 0 &&
    holds.length === 0 &&
    blobs.length === 0 &&
    packs.length === 0 &&
    (change.stores ?? []).length === 0 &&
    change.useStore === undefined &&
    change.runsArchive === undefined
  )
    throw new InputError(
      "settings change proposes nothing: give a cap, an FFmpeg path, a provider limit, a provider's rate, a store, a hold or a file's blob id to acknowledge, an extension package, or an environment variable to allow",
    );
  checkAllow(allow, settings, proposedIn);
  checkStores(change, settings.storage?.stores ?? {});
  const selected = settings.storage?.runs;
  if (change.runsArchive) {
    const { use, uri, mode } = change.runsArchive;
    const stores = {
      ...settings.storage?.stores,
      ...Object.fromEntries((change.stores ?? []).map((s) => [s.name, s.definition])),
    };
    const target = storageSettingsSchema.safeParse({ runs: { use, archive: mode }, stores });
    if (!target.success || !target.data.runs?.archive)
      throw new InputError(
        "choose explicit or automatic archiving; automatic requires a writable runs store",
      );
    if (
      !selected ||
      typeof selected !== "object" ||
      !("use" in selected) ||
      selected.use !== use ||
      target.data.stores?.[use]?.uri !== uri
    )
      throw new InputError("the selected runs store has changed");
  } else if (change.stores && selected) {
    const held = storageSettingsSchema.safeParse({
      runs: selected,
      stores: settings.storage?.stores,
    });
    const runs = held.data?.runs;
    if (runs?.archive === "automatic") {
      const replacement = change.stores.find((s) => s.name === runs.use)?.definition;
      if (
        replacement &&
        (replacement.access === "read" || replacement.uri !== held.data?.stores?.[runs.use]?.uri)
      )
        throw new InputError("changing the automatic runs destination requires --runs-archive");
    }
  }
  for (const pack of packs) {
    if (
      typeof pack?.package !== "string" ||
      (pack.version !== null && typeof pack.version !== "string")
    )
      throw new InputError("each extension must name a package and the version it resolved to");
  }
  for (const [field, value] of caps) {
    if (!(CAP_FIELDS as readonly string[]).includes(field) || !usd(value))
      throw new InputError(`caps.${field} must be ${USD_RULE}`);
  }
  if (change.ffmpeg !== undefined) {
    const file = change.ffmpeg;
    if (
      typeof file !== "string" ||
      UNSHOWABLE.test(file) ||
      !isAbsolute(file) ||
      !statSync(file, { throwIfNoEntry: false })?.isFile()
    )
      throw new InputError(
        "audio.ffmpeg must be the absolute path of an existing file, with no control characters",
      );
  }
  checkShownLimits(limits);
  for (const { provider, limit } of limits) {
    const of = `the limit of provider "${provider}"`;
    if (!(LIMIT_KINDS as readonly string[]).includes(limit.kind))
      throw new InputError(`${of}: kind must be one of ${LIMIT_KINDS.join(", ")}`);
    if (limit.usd !== undefined && !usd(limit.usd))
      throw new InputError(`${of}: usd must be ${USD_RULE}`);
    if (!Object.hasOwn(settings.providers, provider) && !isCoreAdapter(provider))
      throw new InputError(
        `provider "${provider}" is not in the settings' providers and is not a core adapter id (${CORE_ADAPTERS.map((a) => a.id).join(", ")}); add its entry by hand first`,
      );
  }
  const rated = new Set<string>();
  for (const { provider, usdPerCredit } of rates) {
    const of = `the rate of provider "${provider}"`;
    if (typeof provider !== "string" || provider.trim() === "")
      throw new InputError("each rate must name a provider id");
    if (rated.has(provider))
      throw new InputError(`two rates name provider "${provider}": give one rate per provider`);
    rated.add(provider);
    if (usdPerCredit !== undefined && (!usd(usdPerCredit) || usdPerCredit === 0))
      throw new InputError(`${of}: usdPerCredit must be ${USD_RULE}, and not 0`);
    if (!Object.hasOwn(settings.providers, provider) && !isCoreAdapter(provider))
      throw new InputError(
        `provider "${provider}" is not in the settings' providers and is not a core adapter id (${CORE_ADAPTERS.map((a) => a.id).join(", ")}); add its entry by hand first`,
      );
    if (!adapterOf(provider, settings.providers[provider] ?? {}, proposedIn?.adapters)?.credits)
      throw new InputError(
        `provider "${provider}" does not bill in credits; usdPerCredit applies only to a provider whose adapter meters in credits`,
      );
  }
  for (const id of blobs) {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(id))
      throw new InputError(`blob id "${id}" must be a full Git object id: 40 or 64 hex digits`);
  }
  if (holds.length > 0) {
    const known = new Set(readHolds(settings.stateDir).map((h) => h.id.toLowerCase()));
    for (const id of holds) {
      if (!known.has(id.toLowerCase()))
        throw new InputError(`no spend hold "${id}" in ${settings.stateDir}/holds.jsonl`);
    }
  }
}

/** A store name: plain word characters, as `storage.store` and the shown lines read it. */
const STORE_NAME = /^\w+$/;

/**
 * Refuses (exit 2) a store whose name is not plain word characters or is given twice, whose
 * definition the storage settings would refuse (no auth, an auth kind its scheme does not take), or
 * a `useStore` that no store of the settings or of this change carries.
 */
function checkStores(change: SettingsChange, held: Record<string, unknown>): void {
  const names = new Set<string>();
  for (const { name, definition } of change.stores ?? []) {
    if (typeof name !== "string" || !STORE_NAME.test(name))
      throw new InputError(
        `a store name must be plain word characters (letters, digits, _), not ${JSON.stringify(name)}`,
      );
    if (names.has(name)) throw new InputError(`two stores are named "${name}": give each once`);
    names.add(name);
    const checked = storageSettingsSchema.safeParse({ stores: { [name]: definition } });
    if (!checked.success)
      throw new InputError(
        `store "${name}" is refused: ${checked.error.issues.map((i) => `${i.path.slice(2).join(".") || "definition"} ${i.message}`).join("; ")}`,
      );
  }
  if (
    change.useStore !== undefined &&
    !names.has(change.useStore) &&
    !Object.hasOwn(held, change.useStore)
  )
    throw new InputError(
      `useStore names "${change.useStore}", which no store in the settings or this change defines`,
    );
}

function isCoreAdapter(id: string): boolean {
  return CORE_ADAPTERS.some((a) => a.id === id);
}

/**
 * Each package as it resolves from the project at `cwd`, with its version; exit 2 naming the
 * package when it does not resolve or core would not load its declared api (its entry is not
 * imported).
 */
export function resolvePacks(names: readonly string[], cwd: string): ProposedPack[] {
  return [...new Set(names)].map((name) => proposedPack(name, cwd));
}

/**
 * Refuses (exit 2) a confirmed package that no longer resolves from `cwd`, that core would no
 * longer load, or that resolves to another version than the one the person confirmed.
 */
function recheckPacks(packs: readonly ProposedPack[], cwd: string): void {
  for (const pack of packs) {
    const now = proposedPack(pack.package, cwd);
    if (now.version !== pack.version)
      throw new ExtensionError(
        "extension_refused",
        `extension package "${pack.package}" resolves to version ${now.version ?? "(none)"} from the project ${cwd}, not the ${pack.version ?? "(none)"} that was confirmed; rerun settings change`,
      );
  }
}

/** A limit in its canonical shape; `acceptUnlimited` is true only for kind `unlimited`. */
function normalLimit({ provider, limit }: ProposedLimit): ProposedLimit {
  return {
    provider,
    limit: {
      kind: limit.kind,
      ...(limit.usd !== undefined && { usd: limit.usd }),
      ...(limit.period !== undefined && { period: limit.period }),
      acceptUnlimited: limit.kind === "unlimited" && limit.acceptUnlimited === true,
    },
  };
}

/**
 * The environment a change is proposed and accepted in (`env`; the process environment when
 * absent), against which its allowances are checked.
 */
export interface ProposedIn {
  env?: Env;
  /**
   * The adapters the proposing context loaded (core and its packs'), so a pack provider's key
   * counts as held here as it does at run time (`holdsKey`); core's alone when absent.
   */
  adapters?: readonly ProviderAdapter[];
}

/**
 * Refuses (exit 2 `invalid_input`) an allowance of a variable that is not refused, or of a name
 * without a value or digest. With `proposedIn`, the environment the change is proposed in, also one that
 * is not, for each variable, what that environment needs now: a variable not refused there (unset,
 * unused by these settings or already allowed for its value), a value that is not the one set now,
 * or one still refused once written (a loopback proxy allowed with any port needs
 * NODE_EXTRA_CA_CERTS allowed too). A pending change confirmed at a terminal is checked without
 * it: the person's shell is not the environment it was proposed in, and the values shown are the
 * ones written.
 */
function checkAllow(
  allow: readonly AllowedVariable[],
  settings: Pick<Settings, "providers" | "environment">,
  proposedIn: ProposedIn | undefined,
): void {
  for (const entry of allow) {
    const name = typeof entry?.name === "string" ? entry.name.toUpperCase() : "";
    if (!(REFUSED_VARIABLES as readonly string[]).includes(name))
      throw new InputError(
        `allowEnvironment names ${JSON.stringify(entry?.name)}, which is not a refused variable (${REFUSED_VARIABLES.join(", ")})`,
      );
    if (proposedIn === undefined && entry.value === undefined && entry.sha256 === undefined)
      throw new InputError(`allowEnvironment ${name} has no value or sha256 to allow`);
  }
  if (allow.length === 0 || proposedIn === undefined) return;
  const env = proposedIn.env;
  const uses = envUses(settings, holdsKey(settings, env, proposedIn.adapters));
  const refused = refusedVariables(settings.environment.allow, env, uses).map((name) =>
    name.toUpperCase(),
  );
  for (const entry of allow) {
    const name = entry.name.toUpperCase();
    if (!refused.includes(name))
      throw new InputError(
        `allowEnvironment names ${name}, which is not refused here (unset, unused by these settings, or already allowed for its value); refused now: ${refused.join(", ") || "none"}`,
      );
    const now = currentBinding(name, env);
    if (now === undefined)
      throw new InputError(`${name} cannot be allowed: ${bindingProblem(name, env)}`);
    if (now.value !== entry.value || now.sha256 !== entry.sha256)
      throw new InputError(
        `${name} is now ${bindingWords(now)}, not the ${bindingWords({ ...entry, name })} proposed; propose it again`,
      );
  }
  const merged = mergedAllow(settings.environment.allow, allow);
  const still = refusedVariables(merged, env, uses)
    .map((name) => name.toUpperCase())
    .filter((name) => allow.some((entry) => entry.name.toUpperCase() === name));
  if (still.length > 0)
    throw new InputError(
      `${still.join(", ")} would still be refused: a proxy on a loopback host is allowed with any port only together with NODE_EXTRA_CA_CERTS, so allow both in one change`,
    );
}

/** `listed` with each of `added` put in place of the entry of the same name, or appended. */
function mergedAllow(
  listed: readonly AllowedVariable[],
  added: readonly AllowedVariable[],
): AllowedVariable[] {
  const key = (entry: AllowedVariable) => entry.name.toUpperCase();
  const replaced = new Map(added.map((entry) => [key(entry), entry]));
  const kept = listed.map((entry) => replaced.get(key(entry)) ?? entry);
  const have = new Set(listed.map(key));
  return [...kept, ...added.filter((entry) => !have.has(key(entry)))];
}

/**
 * The change in a canonical shape: caps in field order, limits in order of provider id (so the
 * order they were given in never changes the request), holds deduplicated in order.
 */
export function normalChange(change: SettingsChange): SettingsChange {
  const caps: Partial<Record<CapField, number>> = {};
  for (const field of CAP_FIELDS) {
    const value = change.caps?.[field];
    if (value !== undefined) caps[field] = value;
  }
  const holds = [...new Set(change.acknowledgeHolds ?? [])];
  const blobs = [...new Set(change.acknowledgeBlobs ?? [])];
  const allowNames = new Set<string>();
  const allow: AllowedVariable[] = [];
  for (const entry of change.allowEnvironment ?? []) {
    const name = entry.name.toUpperCase();
    if (allowNames.has(name)) continue;
    allowNames.add(name);
    allow.push({
      name,
      ...(entry.value !== undefined && { value: entry.value }),
      ...(entry.sha256 !== undefined && { sha256: entry.sha256 }),
    });
  }
  const seen = new Set<string>();
  const packs: ProposedPack[] = [];
  for (const pack of change.extensions ?? []) {
    if (seen.has(pack.package)) continue;
    seen.add(pack.package);
    packs.push({ package: pack.package, version: pack.version ?? null });
  }
  const limits = (change.limits ?? [])
    .map(normalLimit)
    .sort((a, b) => (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0));
  const rates = (change.rates ?? [])
    .map(
      ({ provider, usdPerCredit }): ProposedRate => ({
        provider,
        ...(usdPerCredit !== undefined && { usdPerCredit }),
      }),
    )
    .sort((a, b) => (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0));
  const stores = (change.stores ?? [])
    .map(
      ({ name, definition: d }): ProposedStore => ({
        name,
        definition: {
          uri: d.uri,
          ...(d.access !== undefined && { access: d.access }),
          auth:
            d.auth?.kind === "keys"
              ? {
                  kind: "keys",
                  env: {
                    id: d.auth.env.id,
                    secret: d.auth.env.secret,
                    ...(d.auth.env.sessionToken !== undefined && {
                      sessionToken: d.auth.env.sessionToken,
                    }),
                    ...(d.auth.env.expiresAt !== undefined && { expiresAt: d.auth.env.expiresAt }),
                  },
                }
              : ({ kind: d.auth?.kind } as StoreAuth),
        },
      }),
    )
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {
    ...(Object.keys(caps).length > 0 && { caps }),
    ...(change.ffmpeg !== undefined && { ffmpeg: change.ffmpeg }),
    ...(limits.length > 0 && { limits }),
    ...(rates.length > 0 && { rates }),
    ...(allow.length > 0 && { allowEnvironment: allow }),
    ...(holds.length > 0 && { acknowledgeHolds: holds }),
    ...(blobs.length > 0 && { acknowledgeBlobs: blobs }),
    ...(packs.length > 0 && { extensions: packs }),
    ...(stores.length > 0 && { stores }),
    ...(change.useStore !== undefined && { useStore: change.useStore }),
    ...(change.runsArchive && { runsArchive: change.runsArchive }),
  };
}

/** The field path of a named store, which its `confirmedBy` entry is named for. */
export function storeField(name: string): string {
  return `storage.stores.${name}`;
}

/** A store as a person reads it: its address without a password, access, and where its keys come from. */
function storeWords({ uri, access, auth }: ProposedStore["definition"]): string {
  const variables =
    auth.kind === "keys"
      ? ` (variables ${[auth.env.id, auth.env.secret, auth.env.sessionToken, auth.env.expiresAt].filter(Boolean).join(", ")})`
      : "";
  return `${redactAddress(uri)}, access ${access ?? (auth.kind === "anonymous" ? "read" : "read-write")}, auth ${auth.kind}${variables}`;
}

/** The field path a rate is written to, which its `confirmedBy` entry is named for. */
export function rateField(provider: string): string {
  return `providers.${provider}.usdPerCredit`;
}

/** A package as a person is shown it: `name@version`, or the name alone with no version. */
export function packLabel(pack: ProposedPack): string {
  return pack.version !== null ? `${pack.package}@${pack.version}` : pack.package;
}

/** Each cap as a person reads it. */
export const CAP_WORDS: Record<CapField, string> = {
  runUsd: "run cap",
  dailyUsd: "daily cap",
  workItemUsd: "work-item cap",
};

/** The field path a limit is written to, which its `confirmedBy` entry is named for. */
export function limitField(provider: string): string {
  return `providers.${provider}.limit`;
}

/**
 * A provider's limit as a person reads it, on the line its field path names: the amount, the kind
 * and the period, and for kind `unlimited` whether a key with no limit is accepted (it is written
 * only then).
 */
function limitWords(limit: ProviderLimit): string {
  const amount =
    limit.usd !== undefined ? `limit of ${amountWords(limit.usd)}` : "limit with no amount stated";
  const period = limit.period !== undefined ? `, resets ${limit.period}` : "";
  const unlimited =
    limit.kind !== "unlimited"
      ? ""
      : unaccepted(limit)
        ? ", a key with no limit not accepted, so this limit is not written"
        : ", a key with no limit accepted";
  return `${amount}, kind ${limit.kind}${period}${unlimited}`;
}

function archiveWords({ mode, use, uri }: NonNullable<SettingsChange["runsArchive"]>): string {
  return `Run archive ${use} (${redactAddress(uri)}): ${mode === "automatic" ? "automatically upload runs including private prompts and rejected candidates" : "upload only with runs push"}`;
}

/**
 * The flat fields a person is shown for a change, in order: each named by the field path its
 * `confirmedBy` entry records (the packages share `extensions`), each cap and each provider's limit
 * in words.
 */
function changeDetails(change: SettingsChange): Record<string, unknown> {
  const details: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(change.caps ?? {}))
    details[`caps.${field}`] = `${CAP_WORDS[field as CapField]} of ${amountWords(value)}`;
  if (change.ffmpeg !== undefined)
    details["audio.ffmpeg"] = `FFmpeg executable at ${change.ffmpeg}`;
  for (const proposed of change.limits ?? [])
    details[limitField(proposed.provider)] = limitWords(proposed.limit);
  for (const { provider, usdPerCredit } of change.rates ?? [])
    details[rateField(provider)] =
      usdPerCredit !== undefined
        ? `${amountWords(usdPerCredit)} per credit`
        : "rate not given: left unset; spend is reported in credits";
  if (change.allowEnvironment !== undefined)
    details["environment.allow"] =
      `allow ${change.allowEnvironment.map(bindingWords).join(", ")}: whoever runs the proxy or certificate they name can read every key sent through it; a different value is refused again`;
  if (change.acknowledgeHolds !== undefined)
    details["spend.acknowledgedHolds"] = change.acknowledgeHolds.join(", ");
  if (change.acknowledgeBlobs !== undefined)
    details["keyGuard.acknowledgedBlobs"] = change.acknowledgeBlobs.join(", ");
  if (change.extensions !== undefined)
    details["extensions"] = change.extensions.map(packLabel).join(", ");
  for (const { name, definition } of change.stores ?? [])
    details[storeField(name)] = `store ${name}: ${storeWords(definition)}`;
  if (change.runsArchive) details["storage.runs.archive"] = archiveWords(change.runsArchive);
  if (change.useStore !== undefined) details["storage.store"] = `use store ${change.useStore}`;
  return details;
}

/** True for a limit that is never written: kind `unlimited` without `acceptUnlimited`. */
function unaccepted(limit: ProviderLimit): boolean {
  return limit.kind === "unlimited" && limit.acceptUnlimited !== true;
}

/**
 * The field paths a confirmation of `change` writes, in the order they are shown: every field it
 * proposes but a limit that is `unaccepted`.
 */
export function changeFields(change: SettingsChange): string[] {
  return [
    ...Object.keys(change.caps ?? {}).map((field) => `caps.${field}`),
    ...(change.ffmpeg !== undefined ? ["audio.ffmpeg"] : []),
    ...(change.limits ?? [])
      .filter((proposed) => !unaccepted(proposed.limit))
      .map((proposed) => limitField(proposed.provider)),
    ...(change.rates ?? [])
      .filter((proposed) => proposed.usdPerCredit !== undefined)
      .map((proposed) => rateField(proposed.provider)),
    ...(change.allowEnvironment !== undefined ? ["environment.allow"] : []),
    ...(change.acknowledgeHolds !== undefined ? ["spend.acknowledgedHolds"] : []),
    ...(change.acknowledgeBlobs !== undefined ? ["keyGuard.acknowledgedBlobs"] : []),
    ...(change.extensions ?? []).map((pack) => `extensions.${pack.package}`),
    ...(change.stores ?? []).map((store) => storeField(store.name)),
    ...(change.useStore !== undefined ? ["storage.store"] : []),
    ...(change.runsArchive ? ["storage.runs.archive"] : []),
  ];
}

/**
 * An allowed variable as a form shows it: a proxy by its host (no scheme, no credentials), a file
 * by its name; never a path, URI or sha256, which the terminal prompt and the record still carry.
 */
export function plainBinding(entry: AllowedVariable): string {
  if (entry.value === undefined) return entry.name;
  const name = () => entry.value!.split(/[\\/]/).pop() ?? "";
  // A drive path (`C:\certs\a.pem`) or a UNC path (`\\host\share\a.pem`) is a file, not a URL.
  let value: string;
  if (/^[a-z]:[\\/]|^[\\/]{2}/i.test(entry.value)) value = name();
  else
    try {
      value = new URL(entry.value).host;
    } catch {
      value = name();
    }
  return `${entry.name} = ${value}${loopbackProxy(entry) ? " (any port)" : ""}`;
}

/**
 * One plain line per change, for a form: no path, digest or URI. The proxy or certificate a key
 * would be sent through is a fact, which a form never folds.
 */
function changePoints(change: SettingsChange): { facts: string[]; points: string[] } {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const facts: string[] = [];
  const points: string[] = [];
  if (change.allowEnvironment !== undefined)
    facts.push(
      `Allow ${change.allowEnvironment.map(plainBinding).join(", ")}; whoever runs that proxy or certificate can read every key sent through it`,
    );
  for (const [field, value] of Object.entries(change.caps ?? {})) {
    const words = CAP_WORDS[field as CapField];
    points.push(`${words.charAt(0).toUpperCase()}${words.slice(1)}: ${dollars(value)}`);
  }
  for (const { provider, limit } of change.limits ?? []) {
    const amount = limit.usd !== undefined ? `${dollars(limit.usd)}, kind` : "kind";
    const period = limit.period !== undefined ? `, resets ${limit.period}` : "";
    points.push(`${provider} limit: ${amount} ${limit.kind}${period}`);
  }
  if (change.acknowledgeHolds !== undefined)
    points.push(
      `Acknowledge ${plural(change.acknowledgeHolds.length, "spend hold", "spend holds")}`,
    );
  if (change.acknowledgeBlobs !== undefined)
    points.push(
      `Mark ${plural(change.acknowledgeBlobs.length, "tracked file", "tracked files")} as checked for keys`,
    );
  if (change.extensions !== undefined)
    points.push(`Add extensions ${change.extensions.map(packLabel).join(", ")}`);
  for (const { name, definition } of change.stores ?? [])
    facts.push(`Store ${name}: ${storeWords(definition)}`);
  if (change.runsArchive) facts.push(archiveWords(change.runsArchive));
  if (change.useStore !== undefined) facts.push(`Use store ${change.useStore}`);
  return { facts, points };
}

/**
 * The request of a change to the settings file at `settingsPath`. Its id is the digest of its
 * body, which holds the whole canonical change: every cap, and every provider with its kind,
 * amount, period and `acceptUnlimited`. A request with a field added, removed or changed is
 * another id. What a person is shown is made here from that same body, one line per field. Exit 2
 * for limits `checkShownLimits` refuses and for a line `checkShownLines` refuses.
 */
export function settingsRequest(settingsPath: string, change: SettingsChange): SettingsRequest {
  const normal = normalChange(change);
  checkShownLimits(normal.limits ?? []);
  const body = { command: "settings change" as const, settings: settingsPath, change: normal };
  const id = digestOf(body);
  const shown = changeDetails(normal);
  // The changes first, then the file once; the first line only counts them, so it stays short.
  const details = { ...shown, settings: settingsPath, digest: id };
  checkShownLines(details);
  const count = Object.keys(shown).length;
  const request: SettingsRequest = {
    kind: "settings",
    id,
    summary: `change ${count} developer setting${count === 1 ? "" : "s"}`,
    question: `Change ${count} developer setting${count === 1 ? "" : "s"}?`,
    ...changePoints(normal),
    details,
    body,
  };
  checkStoresShown(request);
  return request;
}

/**
 * Exit 2 when a form of `request` would leave out a store it writes or selects: a person accepts
 * a store only from a form that shows it whole.
 */
function checkStoresShown(request: SettingsRequest): void {
  const unshown = formLines(request).unshown.filter((line) =>
    /^(Store|Use store|Run archive) /.test(line),
  );
  if (unshown.length === 0) return;
  throw new InputError(
    `refused: a confirmation form cannot show ${unshown.join("; ")} whole; propose each store in a change of its own, with a shorter URI`,
  );
}

/**
 * The pending settings request of `request`, rebuilt from its body and required to make the same
 * id; undefined when it does not.
 */
export function rebuiltSettingsRequest(request: ConfirmRequest): SettingsRequest | undefined {
  const body = request.body;
  if (request.kind !== "settings" || body === undefined || body === null) return undefined;
  const settings = body["settings"];
  const change = body["change"];
  if (typeof settings !== "string" || typeof change !== "object" || change === null)
    return undefined;
  try {
    const rebuilt = settingsRequest(settings, change as SettingsChange);
    return rebuilt.id === request.id && digestOf(body) === request.id ? rebuilt : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The token a form shows for each of `ids`: its shortest prefix of 7 to 11 characters that no other
 * id shares, else `item-<n>` (from 1) when two ids agree that far. A form shows no run of 12 hex
 * characters, and no two ids ever show the same token.
 */
export function shortIds(ids: readonly string[]): string[] {
  const lower = ids.map((id) => id.toLowerCase());
  return lower.map((id, i) => {
    for (let n = 7; n < 12; n++) {
      const prefix = id.slice(0, n);
      if (lower.every((other, j) => j === i || !other.startsWith(prefix))) return prefix;
    }
    return `item-${i + 1}`;
  });
}

/**
 * The ids among `ids` a person kept: each named by its whole id, by the token `shortIds` showed for
 * it, or by a prefix of at least 7 characters that no other proposed id shares. An ambiguous
 * prefix keeps nothing, so removing one of two look-alike ids never acknowledges it.
 */
function keptIds(ids: readonly string[], submitted: readonly string[]): string[] {
  const lower = ids.map((id) => id.toLowerCase());
  const tokens = shortIds(ids);
  return ids.filter((_, i) =>
    submitted.some(
      (s) =>
        s === lower[i] ||
        s === tokens[i] ||
        (s.length >= 7 &&
          lower[i]!.startsWith(s) &&
          lower.every((other, j) => j === i || !other.startsWith(s))),
    ),
  );
}

/** The settings form's field of limit `index` (from 0, in the request's order): `limit<N><Part>`. */
export function limitFormField(
  index: number,
  part: "Kind" | "Usd" | "Period" | "AcceptUnlimited",
): string {
  return `limit${index + 1}${part}`;
}

/** The settings form's field of rate `index` (from 0, in the request's order). */
export function rateFormField(index: number): string {
  return `rate${index + 1}UsdPerCredit`;
}

/**
 * The change a person accepted in the settings form: each proposed field takes the submitted
 * value when the form sent one. A field the form did not offer is never taken: a limit keeps the
 * provider it was proposed for and gets an amount or a period only when it was proposed with one,
 * a provider or cap the change did not name gets nothing, and a hold the change did not propose
 * is dropped. Exit 2 when a submitted value is of the wrong type.
 */
export function editedChange(
  proposed: SettingsChange,
  content: Record<string, unknown>,
): SettingsChange {
  const number = (field: string, fallback: number | undefined): number | undefined => {
    const value = content[field];
    if (value === undefined) return fallback;
    if (!usd(value)) throw new InputError(`the form's ${field} must be ${USD_RULE}`);
    return value;
  };
  const caps: Partial<Record<CapField, number>> = {};
  for (const [field, value] of Object.entries(proposed.caps ?? {}))
    caps[field as CapField] = number(field, value)!;
  let ffmpeg = proposed.ffmpeg;
  const listedFfmpeg = content["ffmpeg"];
  if (ffmpeg !== undefined && listedFfmpeg !== undefined) {
    if (typeof listedFfmpeg !== "string") throw new InputError("the form's ffmpeg must be text");
    ffmpeg = listedFfmpeg;
  }
  const limits = (proposed.limits ?? []).map(({ provider, limit: was }, i): ProposedLimit => {
    const field = (part: Parameters<typeof limitFormField>[1]) => limitFormField(i, part);
    const kind = content[field("Kind")] ?? was.kind;
    if (typeof kind !== "string" || !(LIMIT_KINDS as readonly string[]).includes(kind))
      throw new InputError(`the form's ${field("Kind")} must be one of ${LIMIT_KINDS.join(", ")}`);
    // The form offers an amount or a period only for a limit proposed with one.
    const period = was.period === undefined ? undefined : (content[field("Period")] ?? was.period);
    if (period !== undefined && typeof period !== "string")
      throw new InputError(`the form's ${field("Period")} must be text`);
    const accept = content[field("AcceptUnlimited")] ?? was.acceptUnlimited;
    if (accept !== undefined && typeof accept !== "boolean")
      throw new InputError(`the form's ${field("AcceptUnlimited")} must be true or false`);
    const usdValue = was.usd === undefined ? undefined : number(field("Usd"), was.usd);
    return {
      provider,
      limit: {
        kind: kind as ProviderLimit["kind"],
        ...(usdValue !== undefined && { usd: usdValue }),
        ...(period !== undefined && period !== "" && { period }),
        acceptUnlimited: accept === true,
      },
    };
  });
  const rates = (proposed.rates ?? []).map(({ provider }, i): ProposedRate => {
    const field = rateFormField(i);
    const value = content[field];
    if (value === undefined || value === null || value === "") return { provider };
    if (!usd(value) || value === 0)
      throw new InputError(`the form's ${field} must be ${USD_RULE}, and not 0`);
    return { provider, usdPerCredit: value };
  });
  let allow = proposed.allowEnvironment;
  const listedAllow = content["allowEnvironment"];
  if (allow !== undefined && listedAllow !== undefined) {
    if (typeof listedAllow !== "string")
      throw new InputError(
        "the form's allowEnvironment must be text: the variables shown, comma-separated",
      );
    // A variable is kept by its name; the value allowed is always the one shown, never one typed.
    const kept = new Set(
      [...listedAllow.matchAll(/(?:^|,)\s*([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) =>
        (m[1] as string).toUpperCase(),
      ),
    );
    allow = allow.filter((entry) => kept.has(entry.name.toUpperCase()));
  }
  let holds = proposed.acknowledgeHolds;
  const listed = content["acknowledgeHolds"];
  if (holds !== undefined && listed !== undefined) {
    if (typeof listed !== "string")
      throw new InputError("the form's acknowledgeHolds must be text: hold ids, comma-separated");
    const kept = listed
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((id) => id.toLowerCase());
    holds = keptIds(holds, kept);
  }
  let blobs = proposed.acknowledgeBlobs;
  const listedBlobs = content["acknowledgeBlobs"];
  if (blobs !== undefined && listedBlobs !== undefined) {
    if (typeof listedBlobs !== "string")
      throw new InputError("the form's acknowledgeBlobs must be text: blob ids, comma-separated");
    const kept = listedBlobs
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((id) => id.toLowerCase());
    blobs = keptIds(blobs, kept);
  }
  let packs = proposed.extensions;
  const listedPacks = content["extensions"];
  if (packs !== undefined && listedPacks !== undefined) {
    if (typeof listedPacks !== "string")
      throw new InputError("the form's extensions must be text: package names, comma-separated");
    // A package is kept by its name, or by its name@version as the form showed it.
    const kept = new Set(listedPacks.split(/[\s,]+/).filter(Boolean));
    packs = packs.filter((p) => kept.has(p.package) || kept.has(packLabel(p)));
  }
  return normalChange({
    ...(Object.keys(caps).length > 0 && { caps }),
    ...(ffmpeg !== undefined && { ffmpeg }),
    ...(limits.length > 0 && { limits }),
    ...(rates.length > 0 && { rates }),
    ...(allow !== undefined && allow.length > 0 && { allowEnvironment: allow }),
    ...(holds !== undefined && holds.length > 0 && { acknowledgeHolds: holds }),
    ...(blobs !== undefined && blobs.length > 0 && { acknowledgeBlobs: blobs }),
    ...(packs !== undefined && packs.length > 0 && { extensions: packs }),
    // The form offers no field for a store: it is accepted as shown or declined.
    ...(proposed.stores !== undefined && { stores: proposed.stores }),
    ...(proposed.useStore !== undefined && { useStore: proposed.useStore }),
    ...(proposed.runsArchive && { runsArchive: proposed.runsArchive }),
  });
}

/** The file's own indentation and line ending, so inserted fields look like their neighbours. */
function formattingOf(text: string): FormattingOptions {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const indent = /^([ \t]+)\S/m.exec(text)?.[1];
  if (indent?.startsWith("\t")) return { insertSpaces: false, tabSize: 1, eol };
  return { insertSpaces: true, tabSize: indent?.length ?? 2, eol };
}

/**
 * `text` with the value at `path` set, every byte outside the inserted or replaced span kept.
 * `jsonc-parser`'s own formatting of an edit re-lays out the whole line the edit starts on (a
 * one-line neighbour such as `"reconcile": { "marginUsd": 0.05 }` would be spread out), so the
 * edit is made unformatted and only the formatter's changes inside the new span are taken. The
 * new span is laid out on lines like its neighbours when the object it goes into spans lines, and
 * kept on one line when that object is on one line.
 */
export function setInPlace(text: string, path: string[], value: unknown): string {
  const options = formattingOf(text);
  const tree = parseTree(text);
  let container = tree;
  for (let depth = path.length - 1; depth > 0 && tree !== undefined; depth--) {
    const node = findNodeAtLocation(tree, path.slice(0, depth));
    if (node !== undefined) {
      container = node;
      break;
    }
  }
  const multiline =
    container !== undefined &&
    /\n/.test(text.slice(container.offset, container.offset + container.length));
  for (const made of modify(text, path, value, {})) {
    // An unformatted insert after a neighbour starts `,"key"`; on one line it reads `, "key"`.
    const edit =
      !multiline && /^,\S/.test(made.content)
        ? { ...made, content: `, ${made.content.slice(1)}` }
        : made;
    const next = applyEdits(text, [edit]);
    const start = edit.offset;
    const end = edit.offset + edit.content.length;
    if (!multiline) {
      text = next;
      continue;
    }
    const inside = format(next, { offset: start, length: end - start }, options).filter(
      (e) => e.offset >= start && e.offset + e.length <= end && e.offset < end,
    );
    text = applyEdits(next, inside);
  }
  return text;
}

/** The parts of the file being edited a change depends on, read from its text, not the context. */
function current(text: string): Pick<Settings, "providers" | "extensions"> & {
  storage: { runs: unknown; store: unknown; stores: Record<string, unknown> };
  acknowledgedHolds: string[];
  acknowledgedBlobs: string[];
  allowedEnvironment: AllowedVariable[];
} {
  const doc = parse(text) as unknown;
  const object = (v: unknown): Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const holds = object(object(doc)["spend"])["acknowledgedHolds"];
  const blobs = object(object(doc)["keyGuard"])["acknowledgedBlobs"];
  const allowed = object(object(doc)["environment"])["allow"];
  const packs = object(doc)["extensions"];
  const strings = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((id): id is string => typeof id === "string") : [];
  const storage = object(object(doc)["storage"]);
  return {
    storage: { runs: storage["runs"], store: storage["store"], stores: object(storage["stores"]) },
    extensions: strings(packs),
    providers: object(object(doc)["providers"]) as Settings["providers"],
    acknowledgedHolds: strings(holds),
    acknowledgedBlobs: strings(blobs),
    allowedEnvironment: Array.isArray(allowed)
      ? allowed.filter(
          (entry): entry is AllowedVariable =>
            typeof entry === "object" && entry !== null && typeof entry.name === "string",
        )
      : [],
  };
}

/**
 * Writes a confirmed change into the settings file: only the changed fields and one
 * `confirmedBy.<field path>` entry each (`providers.<id>.limit` per provider), all in one write
 * of the file or, when anything below refuses, none. A limit of kind `unlimited` without
 * `acceptUnlimited` is not written, as the person was shown. Each extension package the file's `extensions` list lacks is appended, after it
 * is checked again from the project at `cwd`, with its own `confirmedBy.extensions.<package>`; one
 * already listed is reported `unchanged`. With no file, it creates one holding the format line and the change. Which
 * provider entries exist and which holds are acknowledged are read from the file as it is now,
 * not from `settings` (an earlier change may have written since they were loaded).
 * The result is loaded as settings from a trial file beside it, and a provider entry the change
 * creates is made by its core adapter and an extension package it adds is loaded, as every run
 * context does, before it replaces the file; a change the settings, the adapter or the extension
 * loader would refuse is not written (exit 2).
 */
export async function applySettingsChange(
  settings: Settings,
  change: SettingsChange,
  confirmation: ChangeConfirmation,
  cwd: string = process.cwd(),
  proposedIn?: ProposedIn,
): Promise<ChangeResult> {
  const path = settings.path;
  const exists = existsSync(path);
  let text = exists ? await readFile(path, "utf8") : `{\n  "format": "${FORMAT}"\n}\n`;
  const now = current(text);
  checkChange(
    change,
    {
      providers: now.providers,
      stateDir: settings.stateDir,
      environment: { allow: now.allowedEnvironment },
      storage: now.storage,
    },
    proposedIn,
  );
  const set = (at: string[], value: unknown) => {
    text = setInPlace(text, at, value);
  };
  const written: string[] = [];
  const created: string[] = [];
  const notWritten: ChangeResult["notWritten"] = [];
  const at = new Date().toISOString();
  const confirmedBy = {
    method: confirmation.method,
    at,
    ...(confirmation.client !== undefined && { client: confirmation.client }),
    ...(confirmation.approver !== undefined && { approver: confirmation.approver }),
    ...(confirmation.url !== undefined && { url: confirmation.url }),
  };

  for (const field of CAP_FIELDS) {
    const value = change.caps?.[field];
    if (value === undefined) continue;
    set(["caps", field], value);
    written.push(`caps.${field}`);
  }
  if (change.ffmpeg !== undefined) {
    set(["audio", "ffmpeg"], change.ffmpeg);
    written.push("audio.ffmpeg");
  }
  for (const { provider, limit } of change.limits ?? []) {
    const field = limitField(provider);
    if (unaccepted(limit)) {
      notWritten.push({
        field,
        reason: 'kind "unlimited" needs acceptUnlimited: true; the provider stays undeclared',
      });
      continue;
    }
    const entry = {
      kind: limit.kind,
      ...(limit.usd !== undefined && { usd: limit.usd }),
      ...(limit.period !== undefined && { period: limit.period }),
      ...(limit.kind === "unlimited" && { acceptUnlimited: true }),
    };
    if (Object.hasOwn(now.providers, provider)) set(["providers", provider, "limit"], entry);
    else {
      set(["providers", provider], { limit: entry });
      created.push(provider);
    }
    written.push(field);
  }
  for (const { provider, usdPerCredit } of change.rates ?? []) {
    const field = rateField(provider);
    if (usdPerCredit === undefined) {
      notWritten.push({
        field,
        reason: "no rate was given; it stays unset and the provider's spend is reported in credits",
      });
      continue;
    }
    if (Object.hasOwn(now.providers, provider) || created.includes(provider))
      set(["providers", provider, "usdPerCredit"], usdPerCredit);
    else {
      set(["providers", provider], { usdPerCredit });
      created.push(provider);
    }
    written.push(field);
  }
  const allow = change.allowEnvironment ?? [];
  if (allow.length > 0) {
    set(["environment", "allow"], mergedAllow(now.allowedEnvironment, allow));
    written.push("environment.allow");
  }
  const holds = change.acknowledgeHolds ?? [];
  if (holds.length > 0) {
    const listed = now.acknowledgedHolds;
    const have = new Set(listed.map((id) => id.toLowerCase()));
    set(
      ["spend", "acknowledgedHolds"],
      [...listed, ...holds.filter((id) => !have.has(id.toLowerCase()))],
    );
    written.push("spend.acknowledgedHolds");
  }
  const blobs = change.acknowledgeBlobs ?? [];
  if (blobs.length > 0) {
    const listed = now.acknowledgedBlobs;
    const have = new Set(listed.map((id) => id.toLowerCase()));
    set(
      ["keyGuard", "acknowledgedBlobs"],
      [...listed, ...blobs.filter((id) => !have.has(id.toLowerCase()))],
    );
    written.push("keyGuard.acknowledgedBlobs");
  }
  const listedPacks = new Set(now.extensions);
  const added = (change.extensions ?? []).filter((p) => !listedPacks.has(p.package));
  const unchanged = (change.extensions ?? [])
    .filter((p) => listedPacks.has(p.package))
    .map((p) => p.package);
  if (added.length > 0) {
    recheckPacks(added, cwd);
    set(["extensions"], [...now.extensions, ...added.map((p) => p.package)]);
    for (const pack of added) written.push(`extensions.${pack.package}`);
  }
  const sameStores: string[] = [];
  for (const { name, definition } of change.stores ?? []) {
    const field = storeField(name);
    if (isDeepStrictEqual(now.storage.stores[name], definition)) sameStores.push(field);
    else {
      set(["storage", "stores", name], definition);
      written.push(field);
    }
  }
  if (change.useStore !== undefined) {
    const use = { use: change.useStore };
    if (isDeepStrictEqual(now.storage.store, use)) sameStores.push("storage.store");
    else {
      set(["storage", "store"], use);
      written.push("storage.store");
    }
  }
  if (change.runsArchive) {
    set(["storage", "runs", "archive"], change.runsArchive.mode);
    written.push("storage.runs.archive");
  }
  unchanged.push(...sameStores);
  if (written.length === 0) return { path, written, notWritten, unchanged };
  const archive = change.runsArchive;
  const consent =
    archive?.mode === "automatic"
      ? { ...confirmedBy, archiveTarget: archiveTarget(archive.use, archive.uri) }
      : undefined;
  for (const field of written) {
    set(
      ["confirmedBy", field],
      field === "storage.runs.archive" && consent ? consent : confirmedBy,
    );
  }

  // Check the result as the settings would load it before it replaces the file.
  await mkdir(dirname(path), { recursive: true });
  const trial = `${path}.${process.pid}.tmp`;
  await writeFile(trial, text);
  // An unrelated change can carry forward only the consent verified at load time.
  const prior =
    settings.storage?.runs?.archive === "automatic"
      ? settings.confirmedBy["storage.runs.archive"]
      : undefined;
  const approval = archive ? consent : prior;
  const trialReceipt = approval && archiveReceipt(trial, approval);
  try {
    if (trialReceipt) await writeFile(trialReceipt.path, trialReceipt.text);
    const env = withConfigOverride(trial);
    const loaded = loadSettings({ env });
    for (const id of created) createProvider(id, loaded.providers[id]!, { env, path });
    // A pack the person confirmed is loaded as every run context would load it, so a pack whose
    // entry cannot load is refused here rather than written and refused by every later command.
    if (added.length > 0) await loadExtensions({ ...loaded, path }, cwd);
  } finally {
    await rm(trial, { force: true });
    if (trialReceipt) await rm(trialReceipt.path, { force: true });
  }
  if (consent) {
    const receipt = archiveReceipt(path, consent);
    await writeFile(receipt.path, receipt.text);
  }
  await writeFile(path, text);
  if (archive?.mode === "explicit")
    await rm(archiveReceipt(path, confirmedBy).path, { force: true });
  return { path, written, notWritten, unchanged };
}
