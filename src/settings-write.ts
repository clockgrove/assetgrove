/**
 * The one writer of the developer settings (design sections 2 and 7): `settings change` proposes
 * caps, a provider's limit, hold acknowledgements and extension packages, a person confirms them, and
 * `applySettingsChange` edits the file in place with `jsonc-parser`, changing only those fields and
 * one `confirmedBy` entry per field path, so every other byte stays as it was. A limit for a core
 * adapter id with no provider entry creates the entry with only `limit`.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { applyEdits, findNodeAtLocation, format, modify, parse, parseTree } from "jsonc-parser";
import type { FormattingOptions } from "jsonc-parser";
import { digestOf } from "./confirm/records.ts";
import type { ConfirmRequest } from "./confirm/prompt.ts";
import { withConfigOverride } from "./env.ts";
import { InputError } from "./errors.ts";
import { ExtensionError } from "./extensions/errors.ts";
import { loadExtensions, proposedPack } from "./extensions/registry.ts";
import { formatLine } from "./formats.ts";
import { CORE_ADAPTERS, createProvider } from "./providers/adapter.ts";
import { LIMIT_KINDS, loadSettings } from "./settings.ts";
import type { ProviderLimit, Settings } from "./settings.ts";
import { readHolds } from "./spend.ts";

const FORMAT = formatLine("settings");

export const CAP_FIELDS = ["runUsd", "dailyUsd", "workItemUsd"] as const;
export type CapField = (typeof CAP_FIELDS)[number];

/** An extension package a change adds to `extensions`, with the version it resolved to. */
export interface ProposedPack {
  package: string;
  version: string | null;
}

/**
 * What a person is asked to write: caps, one provider's limit, hold acknowledgements and the
 * extension packages to add to `extensions`.
 */
export interface SettingsChange {
  caps?: Partial<Record<CapField, number>>;
  limit?: { provider: string; limit: ProviderLimit };
  acknowledgeHolds?: string[];
  acknowledgeBlobs?: string[];
  extensions?: ProposedPack[];
}

/** How a change was confirmed, as each `confirmedBy` entry records it. */
export interface ChangeConfirmation {
  method: "elicitation" | "terminal";
  client?: string;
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

const usd = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/**
 * Refuses (exit 2 `invalid_input`) a change that proposes nothing, a negative cap, a limit kind
 * that is not one of `LIMIT_KINDS`, a provider id that is neither in the settings nor a core
 * adapter id, or a hold id `<stateDir>/holds.jsonl` does not list.
 */
export function checkChange(
  change: SettingsChange,
  settings: Pick<Settings, "providers" | "stateDir">,
): void {
  const caps = Object.entries(change.caps ?? {});
  const holds = change.acknowledgeHolds ?? [];
  const blobs = change.acknowledgeBlobs ?? [];
  const packs = change.extensions ?? [];
  if (
    caps.length === 0 &&
    change.limit === undefined &&
    holds.length === 0 &&
    blobs.length === 0 &&
    packs.length === 0
  )
    throw new InputError(
      "settings change proposes nothing: give a cap, a provider limit, a hold or a file's blob id to acknowledge, or an extension package",
    );
  for (const pack of packs) {
    if (
      typeof pack?.package !== "string" ||
      (pack.version !== null && typeof pack.version !== "string")
    )
      throw new InputError("each extension must name a package and the version it resolved to");
  }
  for (const [field, value] of caps) {
    if (!(CAP_FIELDS as readonly string[]).includes(field) || !usd(value))
      throw new InputError(`caps.${field} must be a number of USD, 0 or more`);
  }
  if (change.limit !== undefined) {
    const { provider, limit } = change.limit;
    if (provider.trim() === "") throw new InputError("provider must name a provider id");
    if (!(LIMIT_KINDS as readonly string[]).includes(limit.kind))
      throw new InputError(`limit kind must be one of ${LIMIT_KINDS.join(", ")}`);
    if (limit.usd !== undefined && !usd(limit.usd))
      throw new InputError("limit usd must be a number of USD, 0 or more");
    if (limit.period !== undefined && limit.period.trim() === "")
      throw new InputError("limit period must not be empty");
    if (!Object.hasOwn(settings.providers, provider) && !isCoreAdapter(provider))
      throw new InputError(
        `provider "${provider}" is not in the settings' providers and is not a core adapter id (${CORE_ADAPTERS.map((a) => a.id).join(", ")}); add its entry by hand first`,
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

/** The change in a canonical shape: caps in field order, holds deduplicated in order. */
export function normalChange(change: SettingsChange): SettingsChange {
  const caps: Partial<Record<CapField, number>> = {};
  for (const field of CAP_FIELDS) {
    const value = change.caps?.[field];
    if (value !== undefined) caps[field] = value;
  }
  const holds = [...new Set(change.acknowledgeHolds ?? [])];
  const blobs = [...new Set(change.acknowledgeBlobs ?? [])];
  const seen = new Set<string>();
  const packs: ProposedPack[] = [];
  for (const pack of change.extensions ?? []) {
    if (seen.has(pack.package)) continue;
    seen.add(pack.package);
    packs.push({ package: pack.package, version: pack.version ?? null });
  }
  return {
    ...(Object.keys(caps).length > 0 && { caps }),
    ...(change.limit !== undefined && {
      limit: {
        provider: change.limit.provider,
        limit: {
          kind: change.limit.limit.kind,
          ...(change.limit.limit.usd !== undefined && { usd: change.limit.limit.usd }),
          ...(change.limit.limit.period !== undefined && { period: change.limit.limit.period }),
          acceptUnlimited: change.limit.limit.acceptUnlimited === true,
        },
      },
    }),
    ...(holds.length > 0 && { acknowledgeHolds: holds }),
    ...(blobs.length > 0 && { acknowledgeBlobs: blobs }),
    ...(packs.length > 0 && { extensions: packs }),
  };
}

/** A package as a person is shown it: `name@version`, or the name alone with no version. */
export function packLabel(pack: ProposedPack): string {
  return pack.version !== null ? `${pack.package}@${pack.version}` : pack.package;
}

/** The flat fields a person is shown for a change, in order. */
function changeDetails(change: SettingsChange): Record<string, unknown> {
  const details: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(change.caps ?? {})) details[`caps.${field}`] = value;
  if (change.limit !== undefined) {
    const { provider, limit } = change.limit;
    details["provider"] = provider;
    details["limit.kind"] = limit.kind;
    if (limit.usd !== undefined) details["limit.usd"] = limit.usd;
    if (limit.period !== undefined) details["limit.period"] = limit.period;
    details["limit.acceptUnlimited"] = limit.acceptUnlimited === true;
  }
  if (change.acknowledgeHolds !== undefined)
    details["spend.acknowledgedHolds"] = change.acknowledgeHolds.join(", ");
  if (change.acknowledgeBlobs !== undefined)
    details["keyGuard.acknowledgedBlobs"] = change.acknowledgeBlobs.join(", ");
  if (change.extensions !== undefined)
    details["extensions"] = change.extensions.map(packLabel).join(", ");
  return details;
}

/** The request of a change to the settings file at `settingsPath`; its id is its body's digest. */
export function settingsRequest(settingsPath: string, change: SettingsChange): SettingsRequest {
  const normal = normalChange(change);
  const body = { command: "settings change" as const, settings: settingsPath, change: normal };
  const id = digestOf(body);
  const details = { settings: settingsPath, ...changeDetails(normal), digest: id };
  return {
    kind: "settings",
    id,
    summary: `change the developer settings ${settingsPath}`,
    details,
    body,
  };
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
 * The change a person accepted in the settings form: each proposed field takes the submitted
 * value when the form sent one. A field the change did not propose is never taken, and a hold
 * the change did not propose is dropped. Exit 2 when a submitted value is of the wrong type.
 */
export function editedChange(
  proposed: SettingsChange,
  content: Record<string, unknown>,
): SettingsChange {
  const number = (field: string, fallback: number | undefined): number | undefined => {
    const value = content[field];
    if (value === undefined) return fallback;
    if (!usd(value)) throw new InputError(`the form's ${field} must be a number of USD, 0 or more`);
    return value;
  };
  const caps: Partial<Record<CapField, number>> = {};
  for (const [field, value] of Object.entries(proposed.caps ?? {}))
    caps[field as CapField] = number(field, value)!;
  let limit: SettingsChange["limit"];
  if (proposed.limit !== undefined) {
    const was = proposed.limit.limit;
    const kind = content["limitKind"] ?? was.kind;
    if (typeof kind !== "string" || !(LIMIT_KINDS as readonly string[]).includes(kind))
      throw new InputError(`the form's limitKind must be one of ${LIMIT_KINDS.join(", ")}`);
    const period = content["limitPeriod"] ?? was.period;
    if (period !== undefined && typeof period !== "string")
      throw new InputError("the form's limitPeriod must be text");
    const accept = content["acceptUnlimited"] ?? was.acceptUnlimited;
    if (accept !== undefined && typeof accept !== "boolean")
      throw new InputError("the form's acceptUnlimited must be true or false");
    const usdValue = number("limitUsd", was.usd);
    limit = {
      provider: proposed.limit.provider,
      limit: {
        kind: kind as ProviderLimit["kind"],
        ...(usdValue !== undefined && { usd: usdValue }),
        ...(period !== undefined && period !== "" && { period }),
        acceptUnlimited: accept === true,
      },
    };
  }
  let holds = proposed.acknowledgeHolds;
  const listed = content["acknowledgeHolds"];
  if (holds !== undefined && listed !== undefined) {
    if (typeof listed !== "string")
      throw new InputError("the form's acknowledgeHolds must be text: hold ids, comma-separated");
    const kept = new Set(
      listed
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((id) => id.toLowerCase()),
    );
    holds = holds.filter((id) => kept.has(id.toLowerCase()));
  }
  let blobs = proposed.acknowledgeBlobs;
  const listedBlobs = content["acknowledgeBlobs"];
  if (blobs !== undefined && listedBlobs !== undefined) {
    if (typeof listedBlobs !== "string")
      throw new InputError("the form's acknowledgeBlobs must be text: blob ids, comma-separated");
    const kept = new Set(
      listedBlobs
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((id) => id.toLowerCase()),
    );
    blobs = blobs.filter((id) => kept.has(id.toLowerCase()));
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
    ...(limit !== undefined && { limit }),
    ...(holds !== undefined && holds.length > 0 && { acknowledgeHolds: holds }),
    ...(blobs !== undefined && blobs.length > 0 && { acknowledgeBlobs: blobs }),
    ...(packs !== undefined && packs.length > 0 && { extensions: packs }),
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
  acknowledgedHolds: string[];
  acknowledgedBlobs: string[];
} {
  const doc = parse(text) as unknown;
  const object = (v: unknown): Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const holds = object(object(doc)["spend"])["acknowledgedHolds"];
  const blobs = object(object(doc)["keyGuard"])["acknowledgedBlobs"];
  const packs = object(doc)["extensions"];
  const strings = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((id): id is string => typeof id === "string") : [];
  return {
    extensions: strings(packs),
    providers: object(object(doc)["providers"]) as Settings["providers"],
    acknowledgedHolds: strings(holds),
    acknowledgedBlobs: strings(blobs),
  };
}

/**
 * Writes a confirmed change into the settings file: only the changed fields and one
 * `confirmedBy.<field path>` entry each. A limit of kind `unlimited` without `acceptUnlimited`
 * is not written. Each extension package the file's `extensions` list lacks is appended, after it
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
): Promise<ChangeResult> {
  const path = settings.path;
  const exists = existsSync(path);
  let text = exists ? await readFile(path, "utf8") : `{\n  "format": "${FORMAT}"\n}\n`;
  const now = current(text);
  checkChange(change, { providers: now.providers, stateDir: settings.stateDir });
  const set = (at: string[], value: unknown) => {
    text = setInPlace(text, at, value);
  };
  const written: string[] = [];
  let created: string | undefined;
  const notWritten: ChangeResult["notWritten"] = [];
  const at = new Date().toISOString();
  const confirmedBy = {
    method: confirmation.method,
    at,
    ...(confirmation.client !== undefined && { client: confirmation.client }),
  };

  for (const field of CAP_FIELDS) {
    const value = change.caps?.[field];
    if (value === undefined) continue;
    set(["caps", field], value);
    written.push(`caps.${field}`);
  }
  if (change.limit !== undefined) {
    const { provider, limit } = change.limit;
    const field = `providers.${provider}.limit`;
    if (limit.kind === "unlimited" && limit.acceptUnlimited !== true) {
      notWritten.push({
        field,
        reason: 'kind "unlimited" needs acceptUnlimited: true; the provider stays undeclared',
      });
    } else {
      const entry = {
        kind: limit.kind,
        ...(limit.usd !== undefined && { usd: limit.usd }),
        ...(limit.period !== undefined && { period: limit.period }),
        ...(limit.kind === "unlimited" && { acceptUnlimited: true }),
      };
      if (Object.hasOwn(now.providers, provider)) set(["providers", provider, "limit"], entry);
      else {
        set(["providers", provider], { limit: entry });
        created = provider;
      }
      written.push(field);
    }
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
  if (written.length === 0) return { path, written, notWritten, unchanged };
  for (const field of written) set(["confirmedBy", field], confirmedBy);

  // Check the result as the settings would load it before it replaces the file.
  await mkdir(dirname(path), { recursive: true });
  const trial = `${path}.${process.pid}.tmp`;
  await writeFile(trial, text);
  try {
    const env = withConfigOverride(trial);
    const loaded = loadSettings({ env });
    if (created !== undefined) createProvider(created, loaded.providers[created]!, { env, path });
    // A pack the person confirmed is loaded as every run context would load it, so a pack whose
    // entry cannot load is refused here rather than written and refused by every later command.
    if (added.length > 0) await loadExtensions({ ...loaded, path }, cwd);
  } finally {
    await rm(trial, { force: true });
  }
  await writeFile(path, text);
  return { path, written, notWritten, unchanged };
}
