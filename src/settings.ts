import { modelDeclarationsSchema } from "./model-declarations.ts";
/**
 * Developer settings: the one per-user file outside every project, and the only input that steers
 * money, code or keys. `loadSettings` finds it, refuses it structurally (exit 2 `settings_invalid`)
 * and fills the defaults. Nothing here reads a key.
 */
import { isGitMarker } from "./git-marker.ts";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { z } from "zod";
import { audioLoudnessSchema } from "./audio/profile.ts";
import type { AudioLoudness } from "./audio/profile.ts";
import {
  configHome,
  configOverride,
  SettingsError,
  stateHome,
  type AllowedVariable,
  type Env,
} from "./env.ts";
import { FormatError, formatLine, readFormat } from "./formats.ts";
import { grantProblems } from "./license.ts";
import { barProblem } from "./policy/cuts.ts";
import { routeOptionsFieldsSchema } from "./routes.ts";

export { SettingsError } from "./env.ts";
import { isInside, realIfExists, realPathOf } from "./real-path.ts";
import { storageSettingsSchema } from "./storage.ts";
import type { StorageSettings } from "./storage.ts";

export const DEFAULT_CAPS = { runUsd: 5, dailyUsd: 10, workItemUsd: 5 } as const;

/** Field names that would hold a secret; refused anywhere in the file, in any case. */
const SECRET_FIELDS = new Set(["apikey", "key", "token", "secret"]);

/**
 * Top-level fields whose keys are ids (providers, roles, operations, field paths, pack package
 * names), not field names.
 */
const RECORD_FIELDS = new Set(["providers", "roles", "routes", "confirmedBy", "extensionSettings"]);

const usd = z.number().finite().nonnegative();
const hex = z.string().regex(/^[0-9a-f]+$/i, "must be hexadecimal");
const name = z.string().min(1);

/** What a person may delegate: picks, spend confirmations and gated commands (docs/settings.md). */
export const DELEGATION_SCOPES = ["pick", "spend", "command"] as const;
export type DelegationScope = (typeof DELEGATION_SCOPES)[number];

/** The developer settings' `delegation` block. */
export interface Delegation {
  /** The person who delegated. */
  by: string;
  scopes: DelegationScope[];
  note?: string;
}

/**
 * The developer settings' `githubApproval` block: where no form or terminal can ask, a person
 * approves on GitHub with an account in `approvers` (src/confirm/github.ts).
 */
export interface GithubApproval {
  /** The repository whose pull requests carry the requests, as `owner/name`. */
  repository: string;
  /** The GitHub logins whose comment approves. */
  approvers: string[];
}

export const LIMIT_KINDS = [
  "key-budget",
  "team-budget",
  "project-hard-limit",
  "workspace-limit",
  "prepaid",
  "unlimited",
] as const;

export type LimitKind = (typeof LIMIT_KINDS)[number];

const limitSchema = z
  .strictObject({
    kind: z.enum(LIMIT_KINDS),
    usd: usd.optional(),
    period: name.optional(),
    acceptUnlimited: z.boolean().optional(),
  })
  .refine((limit) => limit.kind !== "unlimited" || limit.acceptUnlimited === true, {
    message: 'kind "unlimited" needs acceptUnlimited: true',
    path: ["acceptUnlimited"],
  });

const envName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "must be an environment variable name");

/**
 * One `environment.allow` entry: a refused variable bound to the value a person confirmed
 * (src/env.ts `AllowedVariable`); never a name alone.
 */
const allowedVariableSchema = z
  .strictObject({
    name: envName,
    value: z.string().min(1).optional(),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/, "must be a sha256 in lowercase hex")
      .optional(),
  })
  .refine((entry) => entry.value !== undefined || entry.sha256 !== undefined, {
    message: "an allowed variable needs the value or sha256 it is allowed for, never a name alone",
  });

const storeSchema = z.strictObject({
  uri: z
    .string()
    .refine(
      (uri) => /^(s3|https?):\/\/\S+$/.test(uri),
      "must be an s3:// URI or a GroveIndex server's https:// URL",
    ),
  options: z.strictObject({ endpoint: z.url().optional(), region: name.optional() }).optional(),
  credentialsEnv: z.strictObject({
    accessKeyId: envName.optional(),
    secretAccessKey: envName.optional(),
    sessionToken: envName.optional(),
    serverKey: envName.optional(),
  }),
  embeds: z.enum(["here", "server"]).optional(),
  writer: z.boolean().optional(),
});

const searchSchema = z.strictObject({
  store: storeSchema.optional(),
  embedder: z.enum(["local", "scripted", "route"]).optional(),
  model: z.enum(["siglip2-base"]).optional(),
  candidates: z.boolean().optional(),
  nearMatch: z.boolean().optional(),
  folders: z.array(z.string().refine(isAbsolute, "must be an absolute path")).optional(),
});

const providerSchema = z.strictObject({
  adapter: name.optional(),
  keyEnv: envName.optional(),
  /** The platform keeps the key outside this process and attaches it to each request; no key is read. */
  keyAttached: z.literal(true).optional(),
  baseURL: z.url().optional(),
  free: z.boolean().optional(),
  usdPerCredit: z.number().finite().positive().optional(),
  limit: limitSchema.optional(),
});

const outputGrantSchema = z.strictObject({
  license: z.string().optional(),
  plan: z.string().optional(),
  commercial: z.boolean().optional(),
  relabel: z.boolean().optional(),
  attribution: z.string().optional(),
  exclusive: z.boolean().optional(),
});

/** A role or route entry: the provider and model, and what the pair grants and costs. */
const routeSchema = z.strictObject({
  provider: name,
  model: name,
  outputGrant: outputGrantSchema.optional(),
  modelDeclarations: modelDeclarationsSchema.optional(),
  providerTerms: z.string().optional(),
  providerTermsAsOf: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  estimatedCostUsd: usd.optional(),
  /** Per-provider call options, each a plain object; the adapter reads its own entry. */
  providerOptions: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  /**
   * The developer's own declaration of the vendor's training opt-out for this route, and the date
   * it was set; recorded on every call of the route as declared by the developer.
   */
  trainingOptOut: z
    .strictObject({
      optedOut: z.boolean(),
      since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date, YYYY-MM-DD"),
    })
    .optional(),
  /** The route's own fields (`ROUTE_FIELDS`), validated by its schema. */
  ...routeOptionsFieldsSchema.shape,
});

const rate = z.number().finite().min(0).max(1);

/** A cut the developer measured on their own decisions route (src/policy/cuts.ts). */
const promptPolicyCutSchema = z
  .strictObject({
    confirmAt: rate,
    refuseAt: rate,
    refusalRate: rate,
    falseRefusalRate: rate,
  })
  .refine((cut) => cut.confirmAt <= cut.refuseAt, "confirmAt must not be above refuseAt")
  .superRefine((cut, ctx) => {
    const problem = barProblem(cut);
    if (problem !== undefined) ctx.addIssue({ code: "custom", message: problem });
  });

const settingsSchema = z.strictObject({
  format: z.string(),
  stateDir: z.string().refine(isAbsolute, "must be an absolute path").optional(),
  headless: z.strictObject({ operator: name }).optional(),
  /** Confirmations a present person delegated to the agents acting for them (src/confirm/delegation.ts). */
  delegation: z
    .strictObject({
      by: name,
      scopes: z.array(z.enum(DELEGATION_SCOPES)).default([]),
      note: z.string().optional(),
    })
    .optional(),
  /** Confirmations a person gives on GitHub where no form or terminal can ask (src/confirm/github.ts). */
  githubApproval: z
    .strictObject({
      repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "must be owner/name"),
      approvers: z.array(z.string().regex(/^[A-Za-z0-9-]+$/, "must be a GitHub login")).min(1),
    })
    .optional(),
  caps: z
    .strictObject({ runUsd: usd.optional(), dailyUsd: usd.optional(), workItemUsd: usd.optional() })
    .optional(),
  providers: z.record(name, providerSchema).optional(),
  roles: z.record(name, routeSchema).optional(),
  routes: z.record(name, routeSchema).optional(),
  extensions: z.array(name).optional(),
  /** Each listed pack's own block, by package name; the pack's `settingsSchema` validates it. */
  extensionSettings: z.record(name, z.record(z.string(), z.unknown())).optional(),
  environment: z.strictObject({ allow: z.array(allowedVariableSchema) }).optional(),
  reconcile: z
    .strictObject({
      marginUsd: usd.optional(),
      marginPct: z.number().finite().min(0).optional(),
      pendingMaxAgeHours: z.number().finite().positive().optional(),
    })
    .optional(),
  spend: z.strictObject({ acknowledgedHolds: z.array(hex) }).optional(),
  keyGuard: z.strictObject({ acknowledgedBlobs: z.array(hex) }).optional(),
  commands: z
    .strictObject({
      approved: z.array(
        z.strictObject({
          hash: hex,
          kind: name,
          argv: z.array(z.string()).min(1),
          cwd: z.string().optional(),
          note: z.string().optional(),
        }),
      ),
    })
    .optional(),
  promptPolicy: z
    .strictObject({
      allow: z.array(name),
      cuts: z.record(z.string().min(1), promptPolicyCutSchema).optional(),
    })
    .optional(),
  contentCredentials: z
    .strictObject({
      certificate: z.string().refine(isAbsolute, "must be an absolute path"),
      privateKey: z.string().refine(isAbsolute, "must be an absolute path"),
    })
    .optional(),
  confirmedBy: z
    .record(
      name,
      z.strictObject({
        method: name,
        at: name,
        client: z.string().optional(),
        approver: z.string().optional(),
        url: z.string().optional(),
      }),
    )
    .optional(),
  search: searchSchema.optional(),
  /** Storage levels: the store restricted media goes to, and which repositories are public (docs/storage.md). */
  storage: storageSettingsSchema.optional(),
  /**
   * A headless setup's `audio.loudness`, used where the target profile has none; and `audio.ffmpeg`,
   * the absolute path of the FFmpeg executable every FFmpeg run uses (unset: `ffmpeg` on PATH).
   */
  audio: z
    .strictObject({ loudness: audioLoudnessSchema.optional(), ffmpeg: z.string().optional() })
    .optional(),
});

/** The fields core reads in a `providers.<id>` entry; a pack adapter's entry may carry more. */
export const PROVIDER_FIELDS: readonly string[] = Object.keys(providerSchema.shape);

/**
 * The fields of a provider entry beyond core's: those a pack adapter's `providerSettingsSchema`
 * validates (src/providers/adapter.ts). Empty for every entry of a core adapter.
 */
export function providerExtras(entry: ProviderSettings): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(entry).filter(([field]) => !PROVIDER_FIELDS.includes(field)),
  );
}

/** The settings file as written, after validation. */
export type SettingsFile = z.infer<typeof settingsSchema>;
/**
 * A `providers.<id>` entry: core's fields, and for a pack adapter's entry the fields its
 * `providerSettingsSchema` takes (`providerExtras`).
 */
export type ProviderSettings = z.infer<typeof providerSchema> & { [field: string]: unknown };
export type ProviderLimit = z.infer<typeof limitSchema>;

/** Settings with every default filled. */
export interface Settings {
  /** The file the settings came from, whether or not it exists. */
  path: string;
  /** The directory holding the file; confirmation and approval records go beside it. */
  configDir: string;
  /** False when no file exists and these are the defaults. */
  exists: boolean;
  stateDir: string;
  mode: "attended" | "headless";
  headless?: { operator: string };
  /**
   * Confirmations delegated by `by`, set only by a person editing the file outside the repository:
   * within `scopes`, a confirmation that would ask a person is answered and recorded `delegated`.
   */
  delegation?: Delegation;
  /**
   * Set only by a person editing the file: where no form or terminal can ask, a confirmation is
   * given on GitHub by one of `approvers` and recorded `github`.
   */
  githubApproval?: GithubApproval;
  caps: { runUsd: number; dailyUsd: number; workItemUsd: number };
  providers: Record<string, ProviderSettings>;
  roles: NonNullable<SettingsFile["roles"]>;
  routes: NonNullable<SettingsFile["routes"]>;
  extensions: string[];
  /**
   * Each listed pack's block as the developer wrote it, by package name; the registry validates it
   * with the pack's `settingsSchema` and hands the pack the result (src/extensions/registry.ts).
   */
  extensionSettings: Record<string, Record<string, unknown>>;
  environment: { allow: AllowedVariable[] };
  reconcile: NonNullable<SettingsFile["reconcile"]>;
  spend: { acknowledgedHolds: string[] };
  /** Git blob ids of files whose by-name key assignments a person has checked are not live keys. */
  keyGuard: { acknowledgedBlobs: string[] };
  commands: NonNullable<SettingsFile["commands"]>;
  promptPolicy: {
    allow: string[];
    /** Cuts measured on the developer's own decisions routes, keyed `<adapter>:<model>`. */
    cuts: NonNullable<NonNullable<SettingsFile["promptPolicy"]>["cuts"]>;
  };
  /** The C2PA signing certificate chain and key files; absent, a development certificate signs. */
  contentCredentials?: NonNullable<SettingsFile["contentCredentials"]>;
  confirmedBy: NonNullable<SettingsFile["confirmedBy"]>;
  /** The search block (design section 7.2), its defaults filled; absent when the file has none. */
  search?: SearchSettings;
  /** The `storage` block (docs/storage.md): the store's address and each repository's visibility. */
  storage?: StorageSettings;
  /**
   * The `audio.loudness` block a headless setup sets (docs/target-profile.md, "Audio"): audio kinds
   * use it where the target profile has no `audio.loudness`; a profile's own block wins.
   */
  audio?: { loudness?: AudioLoudness; ffmpeg?: string };
}

/** The credential variable names a remote store takes, per scheme. */
export interface StoreCredentialsEnv {
  /** s3:// */
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  /** A GroveIndex server: the variable holding its API key. */
  serverKey?: string;
}

/** Per URI scheme, the credential fields a store must name and those it may also name. */
export const STORE_CREDENTIALS: Record<
  "s3" | "https" | "http",
  { required: (keyof StoreCredentialsEnv)[]; optional: (keyof StoreCredentialsEnv)[] }
> = {
  s3: { required: ["accessKeyId", "secretAccessKey"], optional: ["sessionToken"] },
  https: { required: ["serverKey"], optional: [] },
  http: { required: ["serverKey"], optional: [] },
};

/** A shared remote search store (design sections 7.2 and 7.8). */
export interface SearchStoreSettings {
  /** `s3://`, or a GroveIndex server's `https://` URL (`http://` on a loopback host). */
  uri: string;
  /** s3:// only. */
  options: { endpoint?: string; region?: string };
  /**
   * The names of the variables holding the store's credentials, never the values; the fields
   * follow the URI's scheme (STORE_CREDENTIALS).
   */
  credentialsEnv: StoreCredentialsEnv;
  /**
   * A GroveIndex server only. "here" (default): Assetgrove embeds and sends vectors, fields and
   * text, never media; "server": the server embeds and receives the image views it does not
   * already hold.
   */
  embeds: "here" | "server";
  /** True on the one machine that builds the shared index; false makes the store read-only here. */
  writer: boolean;
}

/** The settings' `search` block with every default filled. */
export interface SearchSettings {
  store?: SearchStoreSettings;
  embedder: "local" | "scripted" | "route";
  model: "siglip2-base";
  candidates: boolean;
  nearMatch: boolean;
  /** Absolute folders whose images are indexed beside the library. */
  folders: string[];
}

export interface LoadOptions {
  env?: Env;
  /** The working directory; every Git work tree holding it is a project the file may not be inside. */
  cwd?: string;
  /** `--target`, when the command has one. */
  target?: string;
  /** Every input file the command reads. */
  inputs?: readonly string[];
  /** Decides case-insensitive containment (win32, darwin) and the config home. */
  platform?: string;
  /**
   * The home directory a repository at which is not a project; the operating system's account
   * home when absent, never `$HOME`, which a project's command line can set.
   */
  home?: string;
}

/** Where the settings file is: `$ASSETGROVE_CONFIG`, else `<configHome>/assetgrove/settings.json`. */
export function settingsPath(env?: Env, platform: string = process.platform): string {
  const override = configOverride(env);
  if (override !== undefined) {
    if (!isAbsolute(override)) {
      throw new SettingsError(`ASSETGROVE_CONFIG must be an absolute path; got "${override}".`);
    }
    return override;
  }
  return join(configHome(env, platform), "assetgrove", "settings.json");
}

/** Finds, validates and completes the developer settings. Throws `SettingsError` on any refusal. */
export function loadSettings(options: LoadOptions = {}): Settings {
  // Left undefined unless a test passes one, so src/env.ts supplies the process environment.
  const env = options.env;
  const platform = options.platform ?? process.platform;
  const path = settingsPath(env, platform);
  const configDir = dirname(path);
  const projects = projectRoots(options);
  const defaultStateDir = join(stateHome(env, platform), "assetgrove");
  const projectOf = (target: string) => {
    const real = realIfExists(resolve(target));
    return projects.find((root) => isInside(real, root, platform));
  };

  if (!existsSync(path)) {
    if (configOverride(env) !== undefined) {
      throw new SettingsError(`ASSETGROVE_CONFIG names ${path}, which does not exist.`);
    }
    refuseConfigDir(configDir, projectOf(configDir));
    refuseDefaultStateDir(defaultStateDir, projectOf(defaultStateDir));
    return complete({ format: formatLine("settings") }, path, configDir, false, defaultStateDir);
  }

  const real = realpathSync.native(path);
  const project = projects.find((root) => isInside(real, root, platform));
  if (project !== undefined) {
    throw new SettingsError(
      `The settings file ${path} is inside the project ${project}; developer settings must live outside every repository.`,
    );
  }
  refuseConfigDir(configDir, projectOf(configDir));
  if (!statSync(real).isFile()) throw new SettingsError(`${path} is not a file.`);

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(real, "utf8"));
  } catch (error) {
    throw new SettingsError(`${path} is not valid JSON: ${(error as Error).message}`, {
      cause: error,
    });
  }

  const secret = secretField(raw, []);
  if (secret !== undefined) {
    throw new SettingsError(
      `${path} has a field named "${secret.at(-1)}" at ${secret.join(".")}; settings never hold a key. Name the environment variable that holds it with keyEnv.`,
    );
  }

  let loaded;
  try {
    loaded = readFormat("settings", raw, path);
  } catch (error) {
    if (error instanceof FormatError) throw new SettingsError(error.message, { cause: error });
    throw error;
  }

  // A pack adapter's entry may carry fields beyond core's; they are set aside here and checked by
  // the adapter's own schema when the providers are made. A core adapter's entry stays strict.
  const { value: core, extras } = setAsideProviderExtras(loaded.value);
  const parsed = settingsSchema.safeParse(core);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => {
      const at = issue.path.length > 0 ? issue.path.join(".") : "(top level)";
      return `${at}: ${issue.message}`;
    });
    throw new SettingsError(`${path} is invalid: ${issues.join("; ")}`, { cause: parsed.error });
  }
  const file = parsed.data;
  for (const [id, fields] of Object.entries(extras))
    if (file.providers?.[id] !== undefined) Object.assign(file.providers[id], fields);

  checkExtensionSettings(file, path);
  checkProviders(file, path);
  checkSearch(file, path);
  if (file.stateDir !== undefined) {
    const inside = projectOf(file.stateDir);
    if (inside !== undefined) {
      throw new SettingsError(
        `${path}: stateDir ${file.stateDir} is inside the project ${inside}.`,
      );
    }
  } else {
    refuseDefaultStateDir(defaultStateDir, projectOf(defaultStateDir));
  }
  // The signing key and certificate are the developer's: never a file a project holds.
  for (const [field, credential] of Object.entries(file.contentCredentials ?? {})) {
    const inside = projectOf(credential);
    if (inside !== undefined) {
      throw new SettingsError(
        `${path}: contentCredentials.${field} ${credential} is inside the project ${inside}; the signing key and certificate must live outside every repository.`,
      );
    }
  }

  return complete(file, path, configDir, true, defaultStateDir);
}

/**
 * The file's value with the fields of each pack adapter's provider entry (`adapter`, or the id,
 * of the form `<pack>:<id>`) beyond core's taken out, and those fields by provider id.
 */
function setAsideProviderExtras(value: unknown): {
  value: unknown;
  extras: Record<string, Record<string, unknown>>;
} {
  const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isObject(value) || !isObject(value["providers"])) return { value, extras: {} };
  const extras: Record<string, Record<string, unknown>> = {};
  const providers: Record<string, unknown> = {};
  for (const [id, entry] of Object.entries(value["providers"])) {
    const adapter = isObject(entry) ? (entry["adapter"] ?? id) : undefined;
    if (!isObject(entry) || typeof adapter !== "string" || !/^[^:]+:./.test(adapter)) {
      providers[id] = entry;
      continue;
    }
    const own: Record<string, unknown> = {};
    const rest: Record<string, unknown> = {};
    for (const [field, item] of Object.entries(entry))
      (PROVIDER_FIELDS.includes(field) ? own : rest)[field] = item;
    providers[id] = own;
    if (Object.keys(rest).length > 0) extras[id] = rest;
  }
  return { value: { ...value, providers }, extras };
}

/** Refuses a pack block for a package the `extensions` list does not name. */
function checkExtensionSettings(file: SettingsFile, path: string): void {
  const listed = file.extensions ?? [];
  for (const name of Object.keys(file.extensionSettings ?? {}))
    if (!listed.includes(name))
      throw new SettingsError(
        `${path}: extensionSettings[${JSON.stringify(name)}] is for a pack the extensions list does not name; list the package under extensions, or remove its block.`,
      );
}

function refuseConfigDir(configDir: string, project: string | undefined): void {
  if (project === undefined) return;
  throw new SettingsError(
    `The settings directory ${configDir} is inside the project ${project}; developer settings must live outside every repository.`,
  );
}

function refuseDefaultStateDir(stateDir: string, project: string | undefined): void {
  if (project === undefined) return;
  throw new SettingsError(
    `The default stateDir ${stateDir} (under the state home) is inside the project ${project}; set stateDir to a directory outside every repository.`,
  );
}

function complete(
  file: SettingsFile,
  path: string,
  configDir: string,
  exists: boolean,
  defaultStateDir: string,
): Settings {
  return {
    path,
    configDir,
    exists,
    stateDir: file.stateDir ?? defaultStateDir,
    mode: file.headless ? "headless" : "attended",
    ...(file.headless && { headless: file.headless }),
    ...(file.delegation && { delegation: file.delegation }),
    ...(file.githubApproval && { githubApproval: file.githubApproval }),
    caps: { ...DEFAULT_CAPS, ...file.caps },
    providers: file.providers ?? {},
    roles: file.roles ?? {},
    routes: file.routes ?? {},
    extensions: file.extensions ?? [],
    extensionSettings: file.extensionSettings ?? {},
    environment: { allow: file.environment?.allow ?? [] },
    reconcile: file.reconcile ?? {},
    spend: { acknowledgedHolds: file.spend?.acknowledgedHolds ?? [] },
    keyGuard: { acknowledgedBlobs: file.keyGuard?.acknowledgedBlobs ?? [] },
    commands: file.commands ?? { approved: [] },
    promptPolicy: { allow: file.promptPolicy?.allow ?? [], cuts: file.promptPolicy?.cuts ?? {} },
    ...(file.contentCredentials && { contentCredentials: file.contentCredentials }),
    confirmedBy: file.confirmedBy ?? {},
    ...(file.search && { search: completeSearch(file.search) }),
    ...(file.audio && { audio: file.audio }),
    ...(file.storage && {
      storage: {
        ...(file.storage.store !== undefined && { store: file.storage.store }),
        stores: Object.fromEntries(
          Object.entries(file.storage.stores ?? {}).map(([name, s]) => [
            name,
            { uri: s.uri, access: s.access ?? "read-write", auth: s.auth! },
          ]),
        ),
        repositories: file.storage.repositories ?? {},
        fetch: file.storage.fetch ?? "explicit",
        cache:
          file.storage.cache?.maxBytes !== undefined
            ? { maxBytes: file.storage.cache.maxBytes }
            : {},
        lfs: { access: file.storage.lfs?.access ?? "read-write" },
      },
    }),
  };
}

function completeSearch(search: NonNullable<SettingsFile["search"]>): SearchSettings {
  const { store } = search;
  return {
    ...(store && {
      store: {
        uri: store.uri,
        options: store.options ?? {},
        credentialsEnv: store.credentialsEnv,
        embeds: store.embeds ?? "here",
        writer: store.writer ?? false,
      },
    }),
    embedder: search.embedder ?? "local",
    model: search.model ?? "siglip2-base",
    candidates: search.candidates ?? true,
    nearMatch: search.nearMatch ?? true,
    folders: search.folders ?? [],
  };
}

/** The refusals on the search block zod's per-field schema cannot express. */
function checkSearch(file: SettingsFile, path: string): void {
  const store = file.search?.store;
  if (store !== undefined) {
    // Every remote store is handed its credentials explicitly, in the fields its scheme reads, so
    // the object store never falls back to credentials it finds on the machine.
    const scheme = store.uri.slice(0, store.uri.indexOf(":")) as keyof typeof STORE_CREDENTIALS;
    if (scheme === "s3") {
      if (store.embeds !== undefined)
        throw new SettingsError(
          `${path}: search.store.embeds is for a GroveIndex server URL, not s3://.`,
        );
    } else {
      let url: URL;
      try {
        url = new URL(store.uri);
      } catch {
        throw new SettingsError(`${path}: search.store.uri is not a valid URL.`);
      }
      const shown = `${url.protocol}//${url.host}${url.pathname}`;
      if (url.username !== "" || url.password !== "" || url.search !== "") {
        throw new SettingsError(
          `${path}: search.store.uri ${shown} carries a user name, password or query; settings never hold a key. Name the variable with credentialsEnv.serverKey.`,
        );
      }
      if (scheme === "http" && !isLoopback(url.hostname)) {
        throw new SettingsError(
          `${path}: search.store.uri must be https, or http on a loopback host; got ${shown}.`,
        );
      }
      if (store.options !== undefined) {
        throw new SettingsError(
          `${path}: search.store.options is for s3:// stores, not a server URL.`,
        );
      }
      // The hosted embedder embeds only in a paid request core confirms and records: a server
      // that embeds would embed the library and each query outside that confirmation.
      if (store.embeds === "server" && file.search?.embedder === "route") {
        throw new SettingsError(
          `${path}: search.store.embeds "server" is for the local model; under search.embedder "route" Assetgrove embeds and sends vectors (embeds "here").`,
        );
      }
    }
    const { required, optional } = STORE_CREDENTIALS[scheme];
    const named = Object.keys(store.credentialsEnv) as (keyof StoreCredentialsEnv)[];
    const missing = required.filter((field) => !named.includes(field));
    const foreign = named.filter((field) => !required.includes(field) && !optional.includes(field));
    if (missing.length > 0 || foreign.length > 0) {
      const takes = [...required, ...optional.map((f) => `optional ${f}`)].join(", ");
      throw new SettingsError(
        `${path}: search.store.credentialsEnv for a ${scheme}:// store names ${takes}; ${
          missing.length > 0 ? `missing ${missing.join(", ")}` : `${foreign.join(", ")} is not one`
        }.`,
      );
    }
  }
  const endpoint = file.search?.store?.options?.endpoint;
  if (endpoint !== undefined) {
    const url = new URL(endpoint);
    const shown = `${url.protocol}//${url.host}${url.pathname}`;
    if (url.username !== "" || url.password !== "") {
      throw new SettingsError(
        `${path}: search.store.options.endpoint ${shown} carries a user name or password; settings never hold a key. Name the variables with credentialsEnv.`,
      );
    }
    if (url.search !== "") {
      throw new SettingsError(
        `${path}: search.store.options.endpoint ${shown} carries a query string; settings never hold a key. Name the variables with credentialsEnv.`,
      );
    }
    if (url.protocol !== "https:") {
      throw new SettingsError(
        `${path}: search.store.options.endpoint must be https; got ${shown}.`,
      );
    }
  }
}

/** Endpoint and reference refusals zod's per-field schema cannot express. */
function checkProviders(file: SettingsFile, path: string): void {
  const providers = file.providers ?? {};
  for (const [id, provider] of Object.entries(providers)) {
    const url = provider.baseURL !== undefined ? new URL(provider.baseURL) : undefined;
    const loopback = url !== undefined && isLoopback(url.hostname);
    // Never echo the URL whole: its userinfo or query could carry a key.
    const shown = url === undefined ? "" : `${url.protocol}//${url.host}${url.pathname}`;
    if (url !== undefined && (url.username !== "" || url.password !== "")) {
      throw new SettingsError(
        `${path}: providers.${id}.baseURL ${shown} carries a user name or password; settings never hold a key. Name the environment variable that holds it with keyEnv.`,
      );
    }
    if (url !== undefined && url.search !== "") {
      throw new SettingsError(
        `${path}: providers.${id}.baseURL ${shown} carries a query string; settings never hold a key. Name the environment variable that holds it with keyEnv.`,
      );
    }
    if (url !== undefined && url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
      throw new SettingsError(
        `${path}: providers.${id}.baseURL must be https, or http on a loopback host; got ${shown}.`,
      );
    }
    if (provider.keyAttached === true && provider.keyEnv !== undefined) {
      throw new SettingsError(
        `${path}: providers.${id} sets both keyAttached and keyEnv; with keyAttached the platform attaches the key and no variable is read, so drop keyEnv.`,
      );
    }
    if (provider.free === true && !loopback) {
      throw new SettingsError(
        `${path}: providers.${id}.free is allowed only with a loopback baseURL (localhost, 127.0.0.0/8 or [::1]).`,
      );
    }
  }
  for (const section of ["roles", "routes"] as const) {
    for (const [entry, value] of Object.entries(file[section] ?? {})) {
      if (!Object.hasOwn(providers, value.provider)) {
        throw new SettingsError(
          `${path}: ${section}.${entry} names provider "${value.provider}", which is not in providers.`,
        );
      }
      const problems = value.outputGrant !== undefined ? grantProblems(value.outputGrant) : [];
      if (problems.length > 0) {
        throw new SettingsError(
          `${path}: ${section}.${entry}.outputGrant is not a grant: ${problems.join("; ")}.`,
        );
      }
    }
  }
}

/** True for localhost, 127.0.0.0/8 and ::1. */
export function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * The path of the first field named like a secret, depth-first. The keys of the top-level records
 * (provider ids, role names, operations, confirmed field paths) are ids, not field names.
 */
function secretField(value: unknown, at: string[]): string[] | undefined {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = secretField(item, [...at, String(index)]);
      if (found) return found;
    }
  } else if (typeof value === "object" && value !== null) {
    // A store's auth.env names variables (checked as names by the schema); its fields are not keys.
    const names =
      at.length === 5 &&
      at[0] === "storage" &&
      at[1] === "stores" &&
      at[3] === "auth" &&
      at[4] === "env";
    const ids = (at.length === 1 && RECORD_FIELDS.has(at[0]!)) || names;
    for (const [field, item] of Object.entries(value)) {
      if (!ids && SECRET_FIELDS.has(field.toLowerCase())) return [...at, field];
      const found = secretField(item, [...at, field]);
      if (found) return found;
    }
  }
  return undefined;
}

/** The account's home directory as the operating system records it; undefined when it has none. */
function accountHome(): string | undefined {
  try {
    const { homedir } = userInfo();
    return homedir && isAbsolute(homedir) ? homedir : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The projects in play, by real path: every directory below the home directory holding `.git` at or above the cwd,
 * `--target` and the directory of each input file's real path; and, for a `.git` file (a linked
 * worktree or a submodule), the work tree whose Git directory it points into, with its ancestors.
 */
function projectRoots(options: LoadOptions): string[] {
  const pending = [
    realIfExists(resolve(options.cwd ?? process.cwd())),
    ...(options.target !== undefined ? [realIfExists(resolve(options.target))] : []),
    ...(options.inputs ?? []).map((input) => dirname(realIfExists(resolve(input)))),
  ];
  const roots = new Set<string>();
  // A repository whose top level is the home directory (a dotfiles repository) is not a project:
  // it would hold every default config and state directory.
  const home = options.home ?? accountHome();
  const walked = new Set<string>(home === undefined ? [] : [realIfExists(home)]);
  for (let start = pending.pop(); start !== undefined; start = pending.pop()) {
    // A walked directory's ancestors are walked too, so the walk stops at the first one.
    for (let dir = start; !walked.has(dir); dir = dirname(dir)) {
      walked.add(dir);
      const dotGit = join(dir, ".git");
      if (isGitMarker(dotGit)) {
        roots.add(dir);
        const main = mainWorkTree(dotGit);
        if (main !== undefined) pending.push(main);
        pending.push(...linkedWorkTrees(dotGit));
      }
      if (dirname(dir) === dir) break;
    }
  }
  return [...roots];
}

/**
 * For a `.git` file, the work tree whose `.git` directory holds the Git directory the file names:
 * a linked worktree's main checkout (through `commondir`), or a submodule's superproject.
 */
function mainWorkTree(dotGit: string): string | undefined {
  const named = /^gitdir:[ \t]*(.+?)[ \t]*$/m.exec(readFileIfAny(dotGit) ?? "")?.[1];
  if (named === undefined) return undefined;
  let gitDir = realIfExists(resolve(dirname(dotGit), named));
  const common = readFileIfAny(join(gitDir, "commondir"))?.trim();
  if (common) gitDir = realIfExists(resolve(gitDir, common));
  for (let dir = gitDir; dirname(dir) !== dir; dir = dirname(dir)) {
    if (basename(dir) === ".git") return dirname(dir);
  }
  return undefined;
}

/**
 * For a `.git` directory, the work trees of its linked worktrees, each named by the `gitdir` file
 * of `.git/worktrees/<name>/`, so a project's sibling worktrees are projects too.
 */
function linkedWorkTrees(dotGit: string): string[] {
  let names: string[];
  try {
    names = readdirSync(join(dotGit, "worktrees"));
  } catch {
    return [];
  }
  const trees: string[] = [];
  for (const name of names) {
    const named = readFileIfAny(join(dotGit, "worktrees", name, "gitdir"))?.trim();
    if (named) trees.push(dirname(realIfExists(resolve(dotGit, "worktrees", name, named))));
  }
  return trees;
}

/** The text of `path` when it is a readable file. */
function readFileIfAny(path: string): string | undefined {
  try {
    return statSync(path).isFile() ? readFileSync(path, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The project (a Git work tree, found as loadSettings finds them from the current directory and
 * from the real path itself) that holds the real path of `path`, or of its nearest existing
 * ancestor; undefined when none does.
 */
export function projectHolding(path: string, options: LoadOptions = {}): string | undefined {
  const real = realPathOf(path);
  const platform = options.platform ?? process.platform;
  // The path's own ancestors too: a config in another checkout (a dotfiles repository a symlink
  // points into) is in a repository as much as one in the current directory's project.
  const inputs = [...(options.inputs ?? []), real];
  return projectRoots({ ...options, inputs }).find((root) => isInside(real, root, platform));
}

export { isInside, realPathOf };
