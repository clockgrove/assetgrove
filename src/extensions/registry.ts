/**
 * The registry of asset kinds, hand-off presets and provider adapters (design section 11). Core
 * registers its own (src/extensions/core.ts); an extension package is loaded only when the
 * developer settings' `extensions` list names it, it resolves from the project, its declared `api`
 * is one core speaks and its peer range on `@clockgrove/assetgrove` admits core's version (both read
 * from its package.json before anything is imported, src/extensions/version.ts), and the project's
 * Git does not track its entry file. A package.json dependency or a shared file alone never loads anything.
 */
import { isGitMarker } from "../git-marker.ts";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { EXTENSION_API } from "../extension/api.ts";
import { declaredDownloads, downloadsOn } from "../extension/setup.ts";
import type { DeclaredDownload } from "../extension/setup.ts";
import { bindExtensionSettings, createExtensionContext } from "../extension/context.ts";
import type {
  AssetKind,
  EnginePreset,
  Extension,
  ExtensionContext,
  ProviderAdapter,
  SearchSlot,
} from "../extension/api.ts";
import { SettingsError } from "../env.ts";
import { FRAMES_TRAITS } from "../frames.ts";
import { MEDIA_TRAITS } from "../media.ts";
import { checkKindSchemas } from "../kind-schemas.ts";
import { overlaps, parseStability, qaCheckOf, qaRegistry } from "../qa/stability.ts";
import { OPERATION_ROLES, ROLE_CAPABILITY } from "../routes.ts";
import type { Route } from "../routes.ts";
import type { Settings } from "../settings.ts";
import { CORE_EXTENSION_NAME, coreExtension } from "./core.ts";
import { compatibilityProblem, CORE_PACKAGE, coreVersion } from "./version.ts";
import { ExtensionError, extensionOf, unavailableId } from "./errors.ts";

export { ExtensionError, unavailableId } from "./errors.ts";

/** One loaded extension as `extensions` lists it. */
export interface LoadedExtension {
  name: string;
  /** The package it came from; core is this package. */
  package: string;
  version: string | null;
  /** The entry file's absolute path; null for core. */
  entry: string | null;
  kinds: string[];
  presets: string[];
  adapters: string[];
  /** True when the extension fills the search slot. */
  search?: true;
  /** The tools it declares, when it declares any. */
  tools?: string[];
  /** True when it declares a setup (`assetgrove extensions setup <name>`). */
  setup?: true;
  /** The setup downloads its package.json declares (`assetgrove.downloads`), when it declares any. */
  downloads?: DeclaredDownload[];
  /** The bytes setup downloads on this machine, by those declarations. */
  downloadBytes?: number;
}

/** A tool a loaded pack declares, with the pack's validated settings its executable is read from. */
export interface RegisteredTool {
  id: string;
  /** The extension name of the pack that declares it. */
  pack: string;
  /** The package it came from. */
  package: string;
  /** The field of the pack's settings holding the executable's absolute path. */
  setting: string;
  /** The pack's validated settings. */
  settings: Readonly<Record<string, unknown>>;
  /** What messages call the setting when it is not a pack's `extensionSettings` entry. */
  where?: string;
}

/** What one loaded entry brings: its extension, its package, and its validated settings. */
interface RegistryEntry {
  extension: Extension;
  info: Omit<LoadedExtension, "name" | "kinds" | "presets" | "adapters">;
  /** The pack's `extensionSettings` block parsed by its `settingsSchema`; `{}` without one. */
  settings?: Record<string, unknown>;
}

/**
 * A listed pack a tolerant load (`doctor`) left out: `missing` when it does not resolve or core
 * refuses it, `platform` when its entry says it cannot run on this OS and CPU.
 */
export interface UnloadedPack {
  package: string;
  reason: "missing" | "platform";
  code: string;
  message: string;
}

/** The package that fills the search slot, named when a search-only command is refused. */
export const SEARCH_PACKAGE = "@clockgrove/assetgrove-search";

const EXTENSION_NAME = /^[a-z][a-z0-9-]*$/;
/** An npm package name, with no path parts beyond its scope. */
const PACKAGE_NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

/** Every kind, preset and adapter of core and the loaded extensions. */
export class ExtensionRegistry {
  readonly loaded: readonly LoadedExtension[];
  readonly kinds: readonly AssetKind[];
  readonly presets: ReadonlyMap<string, EnginePreset>;
  readonly adapters: readonly ProviderAdapter[];
  /** The search slot (design section 7.1), when a loaded extension fills it. */
  readonly search: SearchSlot | undefined;
  /** The settings file, named when an id's extension is not loaded. */
  readonly settingsPath: string | undefined;
  /** Every operation with its role: core's table plus the operations the kinds declare. */
  readonly operations: Readonly<Record<string, string>>;
  /** Each loaded pack's validated settings (its defaults filled), by package name. */
  readonly packSettings: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  /** Every tool the loaded packs declare, by id. */
  readonly tools: ReadonlyMap<string, RegisteredTool>;
  /** Each loaded extension by name, with its package and validated settings. */
  readonly extensions: ReadonlyMap<
    string,
    { extension: Extension; package: string; settings: Readonly<Record<string, unknown>> }
  >;
  /** The listed packs a tolerant load left out (`loadExtensions` with `tolerant`); else empty. */
  unloaded: readonly UnloadedPack[] = [];

  constructor(extensions: ReadonlyArray<RegistryEntry>, settingsPath?: string) {
    const names = new Set<string>();
    const kinds = new Map<string, AssetKind>();
    const presets = new Map<string, EnginePreset>();
    const adapters = new Map<string, ProviderAdapter>();
    const loaded: LoadedExtension[] = [];
    const packSettings = new Map<string, Readonly<Record<string, unknown>>>();
    const tools = new Map<string, RegisteredTool>();
    const byName = new Map<
      string,
      { extension: Extension; package: string; settings: Readonly<Record<string, unknown>> }
    >();
    let search: { slot: SearchSlot; by: string } | undefined;
    const operations: Record<string, string> = { ...OPERATION_ROLES };
    const declared = new Map<string, { role: string; by: string }>();
    const add = <T>(table: Map<string, T>, what: string, id: string, value: T, ext: string) => {
      if (table.has(id))
        throw new ExtensionError(
          "extension_conflict",
          `${what} "${id}" of extension "${ext}" is already registered`,
        );
      table.set(id, value);
    };
    for (const { extension, info, settings } of extensions) {
      if (settings !== undefined) packSettings.set(info.package, settings);
      if (names.has(extension.name))
        throw new ExtensionError(
          "extension_conflict",
          `two extensions are named "${extension.name}" (the second from ${info.package})`,
        );
      names.add(extension.name);
      byName.set(extension.name, { extension, package: info.package, settings: settings ?? {} });
      for (const t of extension.tools ?? [])
        add(
          tools,
          "tool",
          t.id,
          {
            id: t.id,
            pack: extension.name,
            package: info.package,
            setting: t.setting,
            settings: settings ?? {},
          },
          extension.name,
        );
      for (const k of extension.kinds ?? []) {
        add(kinds, "asset kind", k.kind, k, extension.name);
        for (const [op, role] of Object.entries(k.operations ?? {})) {
          if (extension.name === CORE_EXTENSION_NAME && OPERATION_ROLES[op] !== role)
            throw new ExtensionError(
              "extension_conflict",
              `kind "${k.kind}" of core declares operation "${op}" with role "${role}", which core's operations do not have`,
            );
          const before = declared.get(op);
          if (before !== undefined && before.role !== role)
            throw new ExtensionError(
              "extension_conflict",
              `operation "${op}" is declared with role "${role}" by kind "${k.kind}" and role "${before.role}" by "${before.by}"`,
            );
          declared.set(op, { role, by: k.kind });
          operations[op] = role;
        }
      }
      for (const p of extension.presets ?? []) add(presets, "preset", p.name, p, extension.name);
      for (const a of extension.adapters ?? []) add(adapters, "adapter", a.id, a, extension.name);
      if (extension.search !== undefined) {
        if (search !== undefined)
          throw new ExtensionError(
            "extension_conflict",
            `the search slot of extension "${extension.name}" is already filled by "${search.by}"`,
          );
        search = { slot: extension.search, by: extension.name };
      }
      loaded.push({
        name: extension.name,
        ...info,
        kinds: (extension.kinds ?? []).map((k) => k.kind),
        presets: (extension.presets ?? []).map((p) => p.name),
        adapters: (extension.adapters ?? []).map((a) => a.id),
        ...(extension.search !== undefined && { search: true as const }),
        ...(extension.tools !== undefined &&
          extension.tools.length > 0 && { tools: extension.tools.map((t) => t.id) }),
        ...(extension.setup !== undefined && { setup: true as const }),
      });
    }
    this.loaded = loaded;
    this.kinds = [...kinds.values()];
    this.presets = presets;
    this.adapters = [...adapters.values()];
    this.search = search?.slot;
    this.settingsPath = settingsPath;
    this.operations = operations;
    this.packSettings = packSettings;
    this.tools = tools;
    this.extensions = byName;
  }

  /**
   * Throws `SettingsError` (exit 2 `settings_invalid`) for a settings route or role entry whose
   * `providerOptions` fail the `routeOptionsSchema` its provider's adapter declares for the
   * operation; a role entry is checked for each operation of its role that no `routes` entry
   * overrides. The route is named.
   */
  checkRouteOptions(
    settings: Pick<Settings, "path" | "providers"> & Partial<Pick<Settings, "routes" | "roles">>,
  ): void {
    const check = (
      where: string,
      route: { provider: string; providerOptions?: Route["providerOptions"] },
      operation: string,
    ) => {
      if (route.providerOptions === undefined) return;
      const entry = settings.providers[route.provider];
      if (entry === undefined) return;
      const adapterId = entry.adapter ?? route.provider;
      const adapter = this.adapters.find((a) => a.id === adapterId);
      if (adapter?.routeOptionsSchema === undefined) return;
      const schema = adapter.routeOptionsSchema[operation];
      if (schema === undefined) return;
      const parsed = schema.safeParse(route.providerOptions);
      if (parsed.success) return;
      const issues = parsed.error.issues.map(
        (issue) =>
          `${where}.providerOptions${issue.path.map((p) => `.${String(p)}`).join("")}: ${issue.message}`,
      );
      throw new SettingsError(
        `${settings.path}: ${where} sends providerOptions the ${adapter.id} adapter refuses for operation "${operation}": ${issues.join("; ")}`,
        { cause: parsed.error },
      );
    };
    for (const [operation, route] of Object.entries(settings.routes ?? {}))
      check(`routes.${operation}`, route, operation);
    // `routes.<operation>` wins over `roles.<role>` (resolveRoute), so the role's options never reach it.
    for (const [role, route] of Object.entries(settings.roles ?? {}))
      for (const [operation, of] of Object.entries(this.operations))
        if (of === role && !Object.hasOwn(settings.routes ?? {}, operation))
          check(`roles.${role}`, route, operation);
  }

  /**
   * Throws `SettingsError` (exit 2 `settings_invalid`) for a `settings.routes` key of a loaded
   * extension that no kind declares. A key of an extension that is not loaded is left alone.
   */
  checkRoutes(settings: Pick<Settings, "routes" | "path">): void {
    for (const key of Object.keys(settings.routes)) {
      const name = extensionOf(key);
      if (name === undefined || name === CORE_EXTENSION_NAME) continue;
      if (!this.loaded.some((l) => l.name === name) || Object.hasOwn(this.operations, key))
        continue;
      const declared = Object.keys(this.operations).filter((op) => extensionOf(op) === name);
      throw new SettingsError(
        `settings.routes[${JSON.stringify(key)}] of ${settings.path} routes an operation extension "${name}" does not declare; its kinds declare: ${declared.length > 0 ? declared.join(", ") : "none"}`,
      );
    }
  }

  /**
   * Throws `extension_unavailable` for an `<ext>:<name>` asset kind no loaded extension provides;
   * an unknown core kind is left to the stage plan (`invalid_input`).
   */
  requireKind(kind: string): void {
    if (extensionOf(kind) !== undefined && !this.kinds.some((k) => k.kind === kind))
      throw unavailableId(kind, "asset kind", this.settingsPath);
  }

  /**
   * The search slot; throws `extension_unavailable` naming the settings line that would load it
   * when no loaded extension fills it (design section 7.1).
   */
  requireSearch(command: string): SearchSlot {
    if (this.search !== undefined) return this.search;
    const where = this.settingsPath ?? "the developer settings";
    throw new ExtensionError(
      "extension_unavailable",
      `${command} needs the search package, which is not loaded; add "${SEARCH_PACKAGE}" to the extensions list in ${where} (install it in the project first)`,
    );
  }
}

/** Core's own entry in a registry: its extension and package. */
export const CORE_ENTRY = {
  extension: coreExtension,
  info: { package: CORE_PACKAGE, version: coreVersion(), entry: null },
};

/** Core alone, for code that runs without loaded settings (tests, library use). */
export const CORE_REGISTRY: ExtensionRegistry = new ExtensionRegistry([CORE_ENTRY]);

function isInside(path: string, dir: string): boolean {
  const rel = relative(dir, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel) && rel.split(sep)[0] !== "..");
}

/** The package's directory, found the way Node resolves a bare name from `cwd`. */
export function resolvePackage(name: string, cwd: string): string | undefined {
  let dir = resolve(cwd);
  for (;;) {
    const candidate = join(dir, "node_modules", ...name.split("/"));
    if (existsSync(join(candidate, "package.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Whether any Git work tree at or above the file at each of `paths` tracks it: the repository
 * holding the entry is asked, and every one around it (an outer project of a nested repository or
 * a linked worktree), not only the cwd's.
 */
function trackedByAnyProject(paths: readonly string[]): boolean {
  for (const path of new Set(paths)) {
    for (let dir = dirname(path); ; dir = dirname(dir)) {
      if (isGitMarker(join(dir, ".git"))) {
        const rel = relative(dir, path);
        const result = spawnSync("git", ["ls-files", "-z", "--", rel], {
          cwd: dir,
          encoding: "utf8",
        });
        if (result.status !== 0 || result.error) {
          throw new ExtensionError(
            "extension_refused",
            `cannot ask Git whether ${dir} tracks ${rel}`,
          );
        }
        if (result.stdout.length > 0) return true;
      }
      if (dirname(dir) === dir) break;
    }
  }
  return false;
}

interface Manifest {
  version?: unknown;
  peerDependencies?: unknown;
  assetgrove?: { api?: unknown; entry?: unknown; downloads?: unknown };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The package `name` as it resolves from `cwd`: its directory, manifest and `assetgrove` block,
 * refused (exit 2) when it does not resolve, its package.json cannot be read, or its declared api
 * and peer range are not ones this core loads. Reads only package.json; imports nothing.
 */
function readPack(
  name: string,
  cwd: string,
  line: string,
): {
  dir: string;
  manifest: Manifest;
  declared: NonNullable<Manifest["assetgrove"]>;
  downloads: DeclaredDownload[];
} {
  if (!PACKAGE_NAME.test(name)) {
    throw new ExtensionError("extension_unavailable", `${line} is not a package name`);
  }
  const dir = resolvePackage(name, cwd);
  if (dir === undefined) {
    throw new ExtensionError(
      "extension_unavailable",
      `${line} does not resolve from the project ${cwd}: install the package there, or remove it from the list`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch (error) {
    throw new ExtensionError("extension_refused", `${line}: its package.json cannot be read`, {
      cause: error,
    });
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ExtensionError("extension_refused", `${line}: its package.json is not a JSON object`);
  }
  const manifest = parsed as Manifest;
  const declared = manifest.assetgrove;
  if (declared === null || typeof declared !== "object") {
    throw new ExtensionError(
      "extension_refused",
      `${line}: its package.json declares no "assetgrove": {"api", "entry"}`,
    );
  }
  const problem = compatibilityProblem(declared.api, manifest.peerDependencies, coreVersion());
  if (problem !== undefined) throw new ExtensionError("extension_refused", `${line} ${problem}`);
  const downloads = declaredDownloads(declared.downloads);
  if (typeof downloads === "string")
    throw new ExtensionError("extension_refused", `${line}: its package.json's ${downloads}`);
  return { dir, manifest, declared, downloads };
}

/**
 * The package and version a settings change proposes to list, as it resolves from `cwd`; exit 2
 * (`extension_unavailable` or `extension_refused`), naming the package, when it does not resolve
 * or its declared api and peer range are not ones this core loads. Its entry is not imported.
 */
export function proposedPack(
  name: string,
  cwd: string,
): { package: string; version: string | null } {
  const { manifest } = readPack(name, cwd, `extension package "${name}"`);
  return { package: name, version: typeof manifest.version === "string" ? manifest.version : null };
}

/** The setup downloads the package `name` declares, as it resolves from `cwd`; nothing is imported. */
export function packDownloads(name: string, cwd: string): DeclaredDownload[] {
  return readPack(name, cwd, `extension package "${name}"`).downloads;
}

/** Checks one listed package and imports its entry; every refusal is before the import. */
async function loadOne(
  name: string,
  index: number,
  cwd: string,
  settingsPath: string,
  block: Record<string, unknown> | undefined,
  log: ((line: string) => void) | undefined,
): Promise<RegistryEntry> {
  const line = `extensions[${index}] "${name}" of ${settingsPath}`;
  const { dir, manifest, declared, downloads } = readPack(name, cwd, line);
  if (typeof declared.entry !== "string" || declared.entry === "") {
    throw new ExtensionError("extension_refused", `${line}: assetgrove.entry must name a file`);
  }
  const entry = resolve(dir, declared.entry);
  const realDir = realpathSync.native(dir);
  let realEntry: string;
  try {
    realEntry = realpathSync.native(entry);
  } catch (error) {
    throw new ExtensionError("extension_refused", `${line}: its entry ${entry} does not exist`, {
      cause: error,
    });
  }
  if (!isInside(realEntry, realDir) || !statSync(realEntry).isFile()) {
    throw new ExtensionError(
      "extension_refused",
      `${line}: its entry ${declared.entry} must be a file inside the package`,
    );
  }
  if (trackedByAnyProject([entry, realEntry])) {
    throw new ExtensionError(
      "extension_refused",
      `${line}: the project's Git tracks its entry ${entry}, so the project could supply its code; install it as a dependency instead of committing it`,
    );
  }
  // A failing import or factory is refused naming the settings line and the package.
  let module: { default?: unknown };
  try {
    module = (await import(pathToFileURL(realEntry).href)) as { default?: unknown };
  } catch (error) {
    throw new ExtensionError(
      "extension_refused",
      `${line}: importing its entry ${realEntry} failed: ${messageOf(error)}`,
      { cause: error },
    );
  }
  const context: ExtensionContext = createExtensionContext(name, log);
  let exported: unknown;
  try {
    exported =
      typeof module.default === "function"
        ? await (module.default as (c: ExtensionContext) => unknown)(context)
        : module.default;
  } catch (error) {
    // An extension that cannot run here (the search package on darwin-x64) says so itself.
    if ((error as { code?: unknown } | null)?.code === "extension_unavailable")
      throw new ExtensionError("extension_unavailable", `${line}: ${messageOf(error)}`, {
        cause: error,
        platform: true,
      });
    throw new ExtensionError(
      "extension_refused",
      `${line}: its entry's default export threw: ${messageOf(error)}`,
      { cause: error },
    );
  }
  const extension = checkExtension(exported, line);
  const settings = packSettingsOf(extension, name, block, settingsPath);
  bindExtensionSettings(context, settings);
  return {
    extension,
    info: {
      package: name,
      version: typeof manifest.version === "string" ? manifest.version : null,
      entry: realEntry,
      ...(downloads.length > 0 && {
        downloads,
        downloadBytes: downloadsOn(downloads).totalBytes,
      }),
    },
    settings,
  };
}

/**
 * The pack's settings: its `extensionSettings` block (`{}` when absent) parsed by its
 * `settingsSchema`, so the schema's defaults sit under the developer's values. Throws
 * `SettingsError` (exit 2 `settings_invalid`) naming the pack and each field when the block fails
 * the schema, or when the pack declares no schema and the developer wrote a block for it.
 */
export function packSettingsOf(
  extension: Extension,
  packageName: string,
  block: Record<string, unknown> | undefined,
  settingsPath: string,
): Record<string, unknown> {
  const where = `${settingsPath}: extensionSettings[${JSON.stringify(packageName)}]`;
  const schema = extension.settingsSchema;
  if (schema === undefined) {
    if (block !== undefined)
      throw new SettingsError(
        `${where}: pack "${extension.name}" (${packageName}) declares no settingsSchema, so it takes no settings; remove the block.`,
      );
    return {};
  }
  const parsed = schema.safeParse(block ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => {
      const field = issue.path.map(String).join(".");
      return `${field === "" ? "(the block)" : field}: ${issue.message}`;
    });
    throw new SettingsError(
      `${where} is refused by pack "${extension.name}" (${packageName}): ${issues.join("; ")}`,
      { cause: parsed.error },
    );
  }
  const value: unknown = parsed.data;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new SettingsError(
      `${where}: pack "${extension.name}"'s settingsSchema must give an object.`,
    );
  return value as Record<string, unknown>;
}

const isZod = (schema: unknown): boolean =>
  typeof schema === "object" &&
  schema !== null &&
  typeof (schema as { safeParse?: unknown }).safeParse === "function";

const CHECK_SOURCES: readonly unknown[] = ["deterministic", "vision", "decision"];

/** The checks core's kinds declare; a pack kind may not declare one that overlaps them. */
const CORE_QA_CHECKS = qaRegistry(coreExtension.kinds ?? []).checks;

/**
 * A pack kind's QA declarations and stability entries, refused with a message naming the problem:
 * each check needs a name (a trailing `*` declares a family), a mode `exact` or `model`, and
 * optionally a string `version` and `operation`, a reason `source` and a `run` function; each entry must pass core's validation (`parseStability`, with
 * `measuredBy` and `labelledSetSha256`) and name a `model` check of the kind.
 */
function checkKindQa(kind: AssetKind, refuse: (why: string) => ExtensionError): void {
  const checks = (kind as { checks?: unknown }).checks;
  const models = new Set<string>();
  if (checks !== undefined) {
    if (!Array.isArray(checks)) throw refuse(`the checks of kind ${kind.kind} must be a list`);
    for (const check of checks as Array<Record<string, unknown> | null>) {
      const name = check?.["name"];
      const mode = check?.["mode"];
      if (
        typeof name !== "string" ||
        name === "" ||
        name === "*" ||
        name.slice(0, -1).includes("*") ||
        (mode !== "exact" && mode !== "model") ||
        (check?.["run"] !== undefined && typeof check["run"] !== "function")
      )
        throw refuse(
          `every check of kind ${kind.kind} must have a name (a "*" only at its end, after a prefix), a mode "exact" or "model" and, if it runs, a run function; got ${JSON.stringify({ name, mode })}`,
        );
      for (const field of ["version", "operation"])
        if (check?.[field] !== undefined && typeof check[field] !== "string")
          throw refuse(`check "${name}" of kind ${kind.kind} has a ${field} that is not a string`);
      if (check?.["source"] !== undefined && !CHECK_SOURCES.includes(check["source"]))
        throw refuse(
          `check "${name}" of kind ${kind.kind} has source ${JSON.stringify(check["source"])}; a source is "deterministic", "vision" or "decision"`,
        );
      const declared = qaCheckOf({ name, mode });
      const core = CORE_QA_CHECKS.find((c) => overlaps(c, declared));
      if (core !== undefined)
        throw refuse(
          `check "${name}" of kind ${kind.kind} overlaps core's check "${core.id}"; a pack declares only its own checks, and core's filter as core declares them`,
        );
      if (mode !== "exact") models.add(name);
    }
  }
  const stability = (kind as { stability?: unknown }).stability;
  if (stability === undefined) return;
  let entries;
  try {
    entries = parseStability(stability);
  } catch (error) {
    throw refuse(`the stability of kind ${kind.kind} is refused: ${messageOf(error)}`);
  }
  for (const entry of entries)
    if (!models.has(entry.checkId))
      throw refuse(
        `the stability of kind ${kind.kind} has an entry for "${entry.checkId}", which is not a "model" check the kind declares`,
      );
}

/** The entry's extension, refused unless its shape and every id hold. */
export function checkExtension(value: unknown, line: string): Extension {
  const refuse = (why: string) => new ExtensionError("extension_refused", `${line}: ${why}`);
  if (value === null || typeof value !== "object")
    throw refuse("its entry's default export is not an extension");
  const ext = value as Partial<Extension>;
  if (ext.api !== EXTENSION_API)
    throw refuse(`its extension declares api ${JSON.stringify(ext.api)}, not ${EXTENSION_API}`);
  if (typeof ext.name !== "string" || !EXTENSION_NAME.test(ext.name))
    throw refuse("its extension name must be lower-case letters, digits and hyphens");
  if (ext.name === CORE_EXTENSION_NAME)
    throw new ExtensionError("extension_conflict", `${line}: the name "core" is core's`);
  const ids: Array<[string, unknown[] | undefined, string]> = [
    ["kinds", ext.kinds, "kind"],
    ["presets", ext.presets, "name"],
    ["adapters", ext.adapters, "id"],
    ["tools", ext.tools, "id"],
  ];
  for (const [field, list, key] of ids) {
    if (list === undefined) continue;
    if (!Array.isArray(list)) throw refuse(`its ${field} must be a list`);
    for (const item of list) {
      const id = (item as Record<string, unknown> | null)?.[key];
      if (
        typeof id !== "string" ||
        !id.startsWith(`${ext.name}:`) ||
        id.length <= ext.name.length + 1
      )
        throw refuse(
          `every id of its ${field} must be "${ext.name}:<name>", got ${JSON.stringify(id)}`,
        );
    }
  }
  for (const tool of ext.tools ?? []) {
    const setting = (tool as { setting?: unknown }).setting;
    if (typeof setting !== "string" || setting === "")
      throw refuse(
        `tool ${tool.id} must name the field of its settings that holds the executable's path, as setting`,
      );
  }
  if (ext.setup !== undefined && typeof ext.setup !== "function")
    throw refuse("its setup must be a function");
  if (ext.downloadOrigins !== undefined) {
    const origins: unknown = ext.downloadOrigins;
    const isOrigin = (value: unknown): boolean => {
      if (typeof value !== "string") return false;
      try {
        const url = new URL(value);
        return (url.protocol === "https:" || url.protocol === "http:") && url.origin === value;
      } catch {
        return false;
      }
    };
    if (!Array.isArray(origins) || !origins.every(isOrigin))
      throw refuse('its downloadOrigins must be a list of http(s) origins ("https://host[:port]")');
  }
  if (ext.unsupported !== undefined && typeof ext.unsupported !== "string")
    throw refuse("its unsupported must be a string");
  if (ext.settingsSchema !== undefined && !isZod(ext.settingsSchema))
    throw refuse("its settingsSchema must be a zod schema");
  for (const adapter of ext.adapters ?? []) {
    if (adapter.providerSettingsSchema !== undefined && !isZod(adapter.providerSettingsSchema))
      throw refuse(`the providerSettingsSchema of adapter ${adapter.id} must be a zod schema`);
    const options: unknown = adapter.routeOptionsSchema;
    if (options === undefined) continue;
    if (options === null || typeof options !== "object" || Array.isArray(options))
      throw refuse(
        `the routeOptionsSchema of adapter ${adapter.id} must be an object of operation to zod schema`,
      );
    for (const [op, schema] of Object.entries(options))
      if (!isZod(schema))
        throw refuse(
          `the routeOptionsSchema of adapter ${adapter.id} for operation "${op}" must be a zod schema`,
        );
  }
  for (const kind of ext.kinds ?? []) checkKindQa(kind, refuse);
  for (const kind of ext.kinds ?? []) {
    const frames = (kind as { frames?: unknown }).frames;
    if (frames !== undefined && !(FRAMES_TRAITS as readonly unknown[]).includes(frames))
      throw refuse(
        `kind ${kind.kind} declares frames ${JSON.stringify(frames)}; a kind's frames are ${FRAMES_TRAITS.map((t) => JSON.stringify(t)).join(" or ")}`,
      );
    const media = (kind as { media?: unknown }).media;
    if (media !== undefined && !(MEDIA_TRAITS as readonly unknown[]).includes(media))
      throw refuse(
        `kind ${kind.kind} declares media ${JSON.stringify(media)}; a kind's media is ${MEDIA_TRAITS.map((t) => JSON.stringify(t)).join(", ")}`,
      );
    if (frames !== undefined && media !== undefined && media !== "image")
      throw refuse(
        `kind ${kind.kind} declares frames ${JSON.stringify(frames)} with media ${JSON.stringify(media)}; only an image kind has frames`,
      );
    checkKindSchemas(kind, refuse);
    const operations = (kind as { operations?: unknown }).operations;
    if (operations === undefined) continue;
    if (operations === null || typeof operations !== "object" || Array.isArray(operations))
      throw refuse(`the operations of kind ${kind.kind} must be an object of operation to role`);
    for (const [op, role] of Object.entries(operations)) {
      if (!op.startsWith(`${ext.name}:`) || op.length <= ext.name.length + 1)
        throw refuse(
          `the operations of kind ${kind.kind} must be named "${ext.name}:<op>", got ${JSON.stringify(op)}`,
        );
      if (typeof role !== "string" || !Object.hasOwn(ROLE_CAPABILITY, role))
        throw refuse(
          `operation "${op}" of kind ${kind.kind} has role ${JSON.stringify(role)}; the roles are ${Object.keys(ROLE_CAPABILITY).join(", ")}`,
        );
    }
  }
  if (ext.search !== undefined) {
    const slot = ext.search as unknown as Record<string, unknown> | null;
    for (const op of ["find", "index", "status"])
      if (slot === null || typeof slot !== "object" || typeof slot[op] !== "function")
        throw refuse(`its search slot must have a ${op} function`);
  }
  return ext as Extension;
}

/**
 * Core and every extension the settings list, each loaded from the project at `cwd`. Throws an
 * `ExtensionError` (exit 2) for a listed package that does not resolve (`extension_unavailable`),
 * one core will not load (`extension_refused`), or a repeated name or id (`extension_conflict`).
 * Each pack's `context.log` writes its lines to `log`, else to this process's stderr.
 */
export async function loadExtensions(
  settings: Pick<Settings, "extensions" | "path"> &
    Partial<Pick<Settings, "routes" | "roles" | "providers" | "extensionSettings">>,
  cwd: string = process.cwd(),
  log?: (line: string) => void,
  options: { tolerant?: boolean } = {},
): Promise<ExtensionRegistry> {
  const listed = settings.extensions;
  const seen = new Set<string>();
  for (const [i, name] of listed.entries()) {
    if (seen.has(name))
      throw new ExtensionError(
        "extension_conflict",
        `extensions[${i}] "${name}" of ${settings.path} is listed twice`,
      );
    seen.add(name);
  }
  const loaded = [];
  const unloaded: UnloadedPack[] = [];
  for (const [i, name] of listed.entries()) {
    try {
      loaded.push(
        await loadOne(name, i, cwd, settings.path, settings.extensionSettings?.[name], log),
      );
    } catch (error) {
      // A tolerant load (doctor) records a pack it cannot load and goes on without it.
      if (
        !options.tolerant ||
        !(error instanceof ExtensionError) ||
        error.code === "extension_conflict"
      )
        throw error;
      unloaded.push({
        package: name,
        reason: error.platform ? "platform" : "missing",
        code: error.code,
        message: error.message,
      });
    }
  }
  const registry = new ExtensionRegistry([CORE_ENTRY, ...loaded], settings.path);
  registry.unloaded = unloaded;
  // Without every listed pack, a route to a left-out pack's adapter cannot be checked.
  if (unloaded.length > 0) return registry;
  if (settings.routes !== undefined)
    registry.checkRoutes({ routes: settings.routes, path: settings.path });
  if (settings.providers !== undefined)
    registry.checkRouteOptions({
      path: settings.path,
      providers: settings.providers,
      ...(settings.routes !== undefined && { routes: settings.routes }),
      ...(settings.roles !== undefined && { roles: settings.roles }),
    });
  return registry;
}
