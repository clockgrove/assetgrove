/**
 * Where settings and the refusal rule read the environment: settings location, config and state homes, and the
 * variables that can redirect or unwrap the TLS carrying a key.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { EnvironmentRefusedError, SettingsError } from "./errors.ts";
import type { Settings } from "./settings.ts";

export type Env = Record<string, string | undefined>;

export { EnvironmentRefusedError, SettingsError };

/**
 * The key variable each adapter reads by default, and the GitHub approval's reading token; settings
 * may name more with `keyEnv`. Each is redacted, kept from a developer's commands and scanned for.
 */
export const DEFAULT_KEY_ENV = [
  "VERCEL_AI_GATEWAY_API_KEY",
  "OPENROUTER_API_KEY",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "TRIPO_API_KEY",
  "STABILITY_API_KEY",
  "ELEVENLABS_API_KEY",
  "ASSETGROVE_GITHUB_TOKEN",
] as const;

/**
 * The read-only GitHub token a GitHub approval is read with (src/confirm/github.ts). Redacted like
 * a key, and refused when it can write a comment.
 */
export const GITHUB_TOKEN_ENV = "ASSETGROVE_GITHUB_TOKEN";

/** `$ASSETGROVE_GITHUB_TOKEN` as set; undefined when unset or empty. */
export function githubToken(env: Env = process.env): string | undefined {
  return env["ASSETGROVE_GITHUB_TOKEN"] || undefined;
}

/** A GitHub token of any format (personal, OAuth, user-to-server, server, refresh), anywhere in a value. */
export const GITHUB_TOKEN_PATTERN = /github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,}/g;

/**
 * The names of the variables that hold a GitHub token other than `$ASSETGROVE_GITHUB_TOKEN`'s:
 * another credential the agent could comment with. A token counts anywhere in a value, such as in
 * `https://x:<token>@github.com` or `Bearer <token>`.
 */
export function otherGithubTokens(env: Env = process.env): string[] {
  const own = env["ASSETGROVE_GITHUB_TOKEN"]?.trim();
  return Object.entries(env)
    .filter(([name]) => name !== GITHUB_TOKEN_ENV)
    .filter(([, value]) =>
      [...(value ?? "").matchAll(GITHUB_TOKEN_PATTERN)].some(([token]) => token !== own),
    )
    .map(([name]) => name)
    .sort();
}

/**
 * Git's user-level configuration and credential files: `$GIT_CONFIG_GLOBAL` (else `~/.gitconfig`),
 * `<XDG config>/git/config`, `~/.git-credentials` and `<XDG config>/git/credentials`, where the
 * XDG config directory is `$XDG_CONFIG_HOME`, else `~/.config`, on every platform as Git reads it.
 */
export function gitUserFiles(env: Env = process.env): { configs: string[]; credentials: string[] } {
  const home = homeDir(env);
  const xdg = env["XDG_CONFIG_HOME"];
  const gitXdg = join(xdg && isAbsolute(xdg) ? xdg : join(home, ".config"), "git");
  const global = env["GIT_CONFIG_GLOBAL"];
  return {
    configs: [
      global && isAbsolute(global) ? global : join(home, ".gitconfig"),
      join(gitXdg, "config"),
    ],
    credentials: [join(home, ".git-credentials"), join(gitXdg, "credentials")],
  };
}

/** GitHub CLI's configuration directory: `$GH_CONFIG_DIR`, else `<configHome>/gh`. */
export function ghConfigDir(env: Env = process.env, platform: string = process.platform): string {
  const dir = env["GH_CONFIG_DIR"];
  if (dir && isAbsolute(dir)) return dir;
  return join(configHome(env, platform), platform === "win32" ? "GitHub CLI" : "gh");
}

/**
 * Key variables no adapter names but an SDK reads on its own: the AI Gateway SDK reads
 * `AI_GATEWAY_API_KEY` when it is given no key. Counted as a key in the environment.
 */
export const SDK_KEY_ENV = ["AI_GATEWAY_API_KEY"] as const;

/**
 * Whether `CLAUDE_CODE_REMOTE` is `true`: set so in every Claude cloud session and never locally,
 * as https://code.claude.com/docs/en/env-vars documents.
 */
export function claudeCloudSession(env: Env = process.env): boolean {
  return env["CLAUDE_CODE_REMOTE"] === "true";
}

/** The one spend variable read: the work item when `--work-item` names none. */
export const WORK_ITEM_ENV = "ASSETGROVE_WORK_ITEM";

/** The value of the key variable `name` as set, untrimmed; undefined when unset. */
export function keyValue(name: string, env: Env = process.env): string | undefined {
  return env[name];
}

/** The variables that move a harness's user-scope config file: `CLAUDE_CONFIG_DIR`, `CODEX_HOME`. */
export function harnessConfigEnv(env: Env = process.env): {
  CLAUDE_CONFIG_DIR?: string;
  CODEX_HOME?: string;
} {
  const { CLAUDE_CONFIG_DIR, CODEX_HOME } = env;
  return {
    ...(CLAUDE_CONFIG_DIR !== undefined && { CLAUDE_CONFIG_DIR }),
    ...(CODEX_HOME !== undefined && { CODEX_HOME }),
  };
}

/** `$ASSETGROVE_WORK_ITEM` as set, untrimmed; undefined when unset. */
export function workItemEnv(env: Env = process.env): string | undefined {
  return env["ASSETGROVE_WORK_ITEM"];
}

/** Whether `$GIT_DIR` is set to a non-empty value. */
export function gitDirSet(env: Env = process.env): boolean {
  return Boolean(env["GIT_DIR"]);
}

/** The search path `PATH` as set; undefined when unset. */
export function searchPath(env: Env = process.env): string | undefined {
  return env["PATH"];
}

/**
 * The Windows search path: `PATH` and `PATHEXT` as set, each found case-insensitively since the
 * Windows environment is; undefined when unset.
 */
export function windowsSearchPath(env: Env = process.env): {
  path: string | undefined;
  pathext: string | undefined;
} {
  const lookup = (name: string): string | undefined => {
    const key = Object.keys(env).find((k) => k.toUpperCase() === name);
    return key === undefined ? undefined : env[key];
  };
  return { path: lookup("PATH"), pathext: lookup("PATHEXT") };
}

/** Variables that redirect or unwrap the TLS carrying a key; refused whatever is configured. */
export const TLS_PROXY_VARIABLES = [
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_SYSTEM_CA",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "NODE_USE_ENV_PROXY",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
] as const;

const profile = {
  variables: ["AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE", "AWS_LOGIN_CACHE_DIRECTORY"],
  files: [
    "$AWS_CONFIG_FILE (default ~/.aws/config)",
    "$AWS_SHARED_CREDENTIALS_FILE (default ~/.aws/credentials)",
    "~/.aws/sso/cache/*",
    "$AWS_LOGIN_CACHE_DIRECTORY (default ~/.aws/login/cache)/*",
  ],
};

const identity = {
  s3: {
    variables: [
      ...profile.variables,
      "AWS_REGION",
      "AWS_DEFAULT_REGION",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_SESSION_TOKEN",
      "AWS_CREDENTIAL_EXPIRATION",
      "AWS_ROLE_ARN",
      "AWS_ROLE_SESSION_NAME",
      "AWS_WEB_IDENTITY_TOKEN_FILE",
      "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
      "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
    ],
    files: [
      ...profile.files,
      "$AWS_WEB_IDENTITY_TOKEN_FILE",
      "$AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
    ],
  },
  az: {
    variables: [
      "AZURE_TENANT_ID",
      "AZURE_CLIENT_ID",
      "AZURE_FEDERATED_TOKEN_FILE",
      "AZURE_CONFIG_DIR",
    ],
    files: ["$AZURE_FEDERATED_TOKEN_FILE", "$AZURE_CONFIG_DIR (default ~/.azure)"],
  },
  gs: {
    variables: ["GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT"],
    files: [
      "$GOOGLE_APPLICATION_CREDENTIALS",
      process.platform === "win32"
        ? "%APPDATA%/gcloud/application_default_credentials.json"
        : "~/.config/gcloud/application_default_credentials.json",
    ],
  },
};

// A credential chain never admits a service endpoint override.
export const AWS_STORE_VARIABLES = [
  ...identity.s3.variables,
  "AWS_ENDPOINT_URL",
  "AWS_ENDPOINT_URL_S3",
  "AWS_PROFILE",
  "AWS_ALLOW_HTTP",
  "AWS_CONTAINER_CREDENTIALS_FULL_URI",
  "AWS_EC2_METADATA_SERVICE_ENDPOINT",
] as const;

const storeVariables = {
  s3: AWS_STORE_VARIABLES,
  az: [
    ...identity.az.variables,
    "AZURE_AUTHORITY_HOST",
    "AZURE_CLIENT_SECRET",
    "AZURE_CLIENT_CERTIFICATE_PATH",
  ],
  gs: [...identity.gs.variables, "STORAGE_EMULATOR_HOST", "GCE_METADATA_HOST", "GCE_METADATA_IP"],
};

const cloudVariables: readonly string[] = Object.values(storeVariables).flat();

/** The Anthropic SDK's endpoint variable; refused when an anthropic adapter is configured. */
export const ANTHROPIC_BASE_URL_VARIABLE = "ANTHROPIC_BASE_URL";

/** The OpenAI SDK's endpoint variable; refused when an openai adapter is configured. */
export const OPENAI_BASE_URL_VARIABLE = "OPENAI_BASE_URL";

/**
 * Variables that can redirect or unwrap a held key or a remote store's data. Each is
 * refused unless allowed, and only when the configured adapters or stores use it.
 */
export const REFUSED_VARIABLES = [
  ...TLS_PROXY_VARIABLES,
  ANTHROPIC_BASE_URL_VARIABLE,
  OPENAI_BASE_URL_VARIABLE,
  ...cloudVariables,
] as const;

/** What the configuration uses, so the variables only those read are refused only then. */
export interface EnvUses {
  /** Cloud SDK inputs and variables that still need a confirmed binding. */
  remoteStore: boolean;
  refusedStoreVariables: Set<string>;
  /** AWS_PROFILE changes the default chain even when its value has been confirmed. */
  s3Identity: boolean;
  storeCredentials: { store: string; kind: string; variables: string[]; files: string[] }[];
  /** The adapter name of each configured provider. */
  adapters: readonly string[];
  /**
   * Whether this process holds a key a configured provider sends (`holdsKey`,
   * src/providers/adapter.ts). With only `keyAttached` keys it holds none: the platform's proxy
   * adds them after a request leaves, so a proxy or CA has no key to redirect or unwrap.
   */
  keysHeld: boolean;
}

/**
 * The uses of `settings`: cloud stores, each provider's adapter (`adapter`, else its id),
 * and whether this process holds a key one of them sends (`keysHeld`).
 */
export function envUses(
  settings: Pick<Settings, "providers" | "storage">,
  keysHeld: boolean,
): EnvUses {
  const storeCredentials: EnvUses["storeCredentials"] = [];
  const refusedStoreVariables = new Set<string>();
  const admitted = new Set<string>();
  let s3Identity = false;
  for (const [store, { uri, auth }] of Object.entries(settings.storage?.stores ?? {})) {
    const scheme = URL.parse(uri)?.protocol.slice(0, -1);
    if (scheme !== "s3" && scheme !== "az" && scheme !== "gs") continue;
    for (const name of storeVariables[scheme]) refusedStoreVariables.add(name);
    if (auth?.kind !== "identity" && auth?.kind !== "profile") continue;
    if (scheme === "s3" && auth.kind === "identity") s3Identity = true;
    const chain = auth.kind === "identity" ? identity[scheme] : profile;
    const variables =
      auth.kind === "profile" ? [auth.env.profile, ...chain.variables] : chain.variables;
    storeCredentials.push({ store, kind: auth.kind, variables, files: chain.files });
    if (auth.kind === "profile" && auth.env.profile === "AWS_PROFILE") admitted.add("AWS_PROFILE");
    for (const name of chain.variables) admitted.add(name);
  }
  // AWS_PROFILE changes the default credential provider’s precedence even when a
  // different store names it. Explicit profiles can use a store-specific variable.
  if (s3Identity) admitted.delete("AWS_PROFILE");
  for (const name of admitted) refusedStoreVariables.delete(name);
  return {
    remoteStore: refusedStoreVariables.size > 0,
    refusedStoreVariables,
    s3Identity,
    storeCredentials,
    adapters: Object.entries(settings.providers).map(([id, entry]) => entry.adapter ?? id),
    keysHeld,
  };
}

function inUse(name: string, uses: EnvUses | undefined): boolean {
  if (uses === undefined) return true;
  if (cloudVariables.includes(name)) return uses.refusedStoreVariables.has(name);
  if (name === ANTHROPIC_BASE_URL_VARIABLE)
    return uses.keysHeld && uses.adapters.includes("anthropic");
  if (name === OPENAI_BASE_URL_VARIABLE) return uses.keysHeld && uses.adapters.includes("openai");
  // A TLS or proxy variable could redirect a held key, or a remote store's data and credentials.
  return uses.keysHeld || uses.remoteStore;
}

/** Variables naming a proxy: bound by scheme, host and port, or with any port on loopback. */
const PROXY_VARIABLES: readonly string[] = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"];

/** Variables naming an endpoint: bound by the URL without credentials, query or fragment. */
const URL_VARIABLES: readonly string[] = [
  ...PROXY_VARIABLES,
  ANTHROPIC_BASE_URL_VARIABLE,
  OPENAI_BASE_URL_VARIABLE,
  "AWS_ENDPOINT_URL",
  "AWS_ENDPOINT_URL_S3",
  "AWS_EC2_METADATA_SERVICE_ENDPOINT",
  "AZURE_AUTHORITY_HOST",
  "STORAGE_EMULATOR_HOST",
];

/** Variables naming a file: bound by its path and the sha256 of its bytes. */
const FILE_VARIABLES: readonly string[] = [
  "NODE_EXTRA_CA_CERTS",
  "AWS_CONFIG_FILE",
  "AWS_SHARED_CREDENTIALS_FILE",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
  "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
  "AZURE_CLIENT_CERTIFICATE_PATH",
  "AZURE_FEDERATED_TOKEN_FILE",
  "GOOGLE_APPLICATION_CREDENTIALS",
];

/** Variables holding a secret: bound by its sha256 alone, so the value is never shown or written. */
export const STORE_SECRET_VARIABLES: readonly string[] = [
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AZURE_CLIENT_SECRET",
  "AWS_CONTAINER_CREDENTIALS_FULL_URI",
];

/** The certificate variable a loopback proxy bound with any port needs bound beside it. */
const CA_VARIABLE = "NODE_EXTRA_CA_CERTS";

/**
 * One `environment.allow` entry: a refused variable allowed only for the value it had when a
 * person confirmed it. `value` is what a person is shown: a URL without credentials, query or
 * fragment (a loopback proxy without its port), a file's path, or the value itself; `sha256` is a
 * file's digest or a secret's. A different value is refused again.
 */
export interface AllowedVariable {
  name: string;
  value?: string;
  sha256?: string;
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

function loopback(host: string): boolean {
  return host === "localhost" || host === "[::1]" || /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * `raw` as a URL with a scheme and a host; undefined otherwise. `localhost:3128` parses with the
 * scheme `localhost:` and no host, so it is not one.
 */
function hostUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    return url.hostname !== "" ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The binding of `raw` set as the refused variable `name`; undefined for a file that cannot be
 * read or a URL variable without a scheme and a host (`bindingProblem` says which), never a digest
 * a person could not check. A proxy on a loopback host is bound without its port
 * (`loopbackProxy`), which `refusedVariables` accepts only beside a bound NODE_EXTRA_CA_CERTS.
 */
export function bindingOf(name: string, raw: string): AllowedVariable | undefined {
  const upper = name.toUpperCase();
  if (FILE_VARIABLES.includes(upper)) {
    try {
      return { name: upper, value: raw, sha256: sha256(readFileSync(raw)) };
    } catch {
      return undefined;
    }
  }
  if (STORE_SECRET_VARIABLES.includes(upper)) return { name: upper, sha256: sha256(raw) };
  if (!URL_VARIABLES.includes(upper)) return { name: upper, value: raw };
  const url = hostUrl(raw);
  if (url === undefined) return undefined;
  const proxy = PROXY_VARIABLES.includes(upper);
  const origin = `${url.protocol}//${url.hostname}`;
  if (proxy && loopback(url.hostname)) return { name: upper, value: origin };
  // The URL parser drops a scheme's default port; http and https get theirs back.
  const defaultPort = url.protocol === "https:" ? ":443" : url.protocol === "http:" ? ":80" : "";
  const port = url.port !== "" ? `:${url.port}` : defaultPort;
  const path = proxy || url.pathname === "/" ? "" : url.pathname;
  return { name: upper, value: `${origin}${port}${path}` };
}

/**
 * Why the refused variable `name` as set now has no binding (`currentBinding` is undefined), with
 * the form it needs; the value is never repeated, as it may hold a credential.
 */
export function bindingProblem(name: string, env: Env = process.env): string {
  const upper = name.toUpperCase();
  const set = setVariants(upper, env);
  if (URL_VARIABLES.includes(upper) && set.some(([, raw]) => hostUrl(raw) === undefined))
    return `${upper} is not a URL with a scheme and a host; set it as http://<host>:<port>`;
  if (FILE_VARIABLES.includes(upper) && set.some(([, raw]) => bindingOf(upper, raw) === undefined))
    return `${upper} names a file that cannot be read`;
  return `${upper} and ${upper.toLowerCase()} hold different values; set one, or both alike`;
}

/** Whether `entry` is a proxy bound with any port on a loopback host. */
export function loopbackProxy(entry: AllowedVariable): boolean {
  if (!PROXY_VARIABLES.includes(entry.name.toUpperCase()) || entry.value === undefined)
    return false;
  try {
    const url = new URL(entry.value);
    return url.port === "" && loopback(url.hostname);
  } catch {
    return false;
  }
}

/** A binding as a person reads it: `NAME=value`, its digest, and "any port" for a loopback proxy. */
export function bindingWords(entry: AllowedVariable): string {
  return [
    entry.value !== undefined ? `${entry.name}=${entry.value}` : entry.name,
    ...(entry.sha256 !== undefined ? [`sha256:${entry.sha256}`] : []),
    ...(loopbackProxy(entry) ? [`(any port; ${CA_VARIABLE} must be allowed too)`] : []),
  ].join(" ");
}

function sameBinding(a: AllowedVariable | undefined, b: AllowedVariable | undefined): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    a.name.toUpperCase() === b.name.toUpperCase() &&
    a.value === b.value &&
    a.sha256 === b.sha256
  );
}

/**
 * The spellings of `name`, one of `REFUSED_VARIABLES`, that are set (on Windows both read one
 * value), with their values.
 */
function setVariants(name: string, env: Env): [string, string][] {
  return [name, name.toLowerCase()].flatMap((variant): [string, string][] => {
    const value = env[variant];
    return value ? [[variant, value]] : [];
  });
}

/**
 * The binding of the refused variable `name` as set now: undefined when it is unset, its file
 * cannot be read, or its two spellings disagree.
 */
export function currentBinding(name: string, env: Env = process.env): AllowedVariable | undefined {
  const bindings = setVariants(name.toUpperCase(), env).map(([, raw]) => bindingOf(name, raw));
  const first = bindings[0];
  return bindings.every((b) => sameBinding(b, first)) ? first : undefined;
}

/**
 * The set variables `checkEnvironment` would refuse, by the name they are set under: each one
 * `allow` does not bind to its current value (every spelling set must match), and a loopback proxy
 * bound with any port unless NODE_EXTRA_CA_CERTS is bound too. Without `uses`, every variable is
 * refused.
 */
export function refusedVariables(
  allow: readonly AllowedVariable[] = [],
  env: Env = process.env,
  uses?: EnvUses,
): string[] {
  const entry = (name: string) => allow.find((e) => e.name.toUpperCase() === name);
  const bound = (name: string) => {
    if (uses?.s3Identity && name === "AWS_PROFILE") return false;
    const set = setVariants(name, env);
    return set.length > 0 && set.every(([, raw]) => sameBinding(bindingOf(name, raw), entry(name)));
  };
  const refused: string[] = [];
  for (const name of REFUSED_VARIABLES) {
    if (!inUse(name, uses)) continue;
    const set = setVariants(name, env);
    if (set.length === 0) continue;
    const allowed = entry(name);
    const anyPort = allowed !== undefined && loopbackProxy(allowed);
    // One report per variable, under the spelling set first.
    if (!bound(name) || (anyPort && !bound(CA_VARIABLE))) refused.push(set[0]![0]);
  }
  return refused;
}

/** The one step that allows refused variables: a settings change a person confirms in one form. */
export interface AllowStep {
  tool: "settings_change";
  arguments: { allowEnvironment: string[] };
  command: string;
}

/**
 * The step that allows `names`: `settings_change` with `allowEnvironment`, and its command line.
 * The values allowed are read from the environment the change is proposed in, never from the
 * caller.
 */
export function allowStep(names: readonly string[]): AllowStep {
  const allow = names.map((name) => name.toUpperCase());
  return {
    tool: "settings_change",
    arguments: { allowEnvironment: allow },
    command: `assetgrove settings change ${allow.map((name) => `--allow-environment ${name}`).join(" ")}`,
  };
}

/**
 * Throws `settings_invalid` when a refused variable is set and `environment.allow` does not bind
 * it to its current value. Run before every command that sends a key. The error shows each value
 * and carries the one step that allows what is set (`allowStep`): `settings_change` with
 * `allowEnvironment`, which a person confirms once and which writes those values to
 * `environment.allow` in the settings file at `settingsPath`.
 */
export function checkEnvironment(
  allow: readonly AllowedVariable[] = [],
  env: Env = process.env,
  uses?: EnvUses,
  settingsPath?: string,
): void {
  const refused = refusedVariables(allow, env, uses);
  if (refused.length === 0) return;
  if (uses?.s3Identity && refused.some((name) => name.toUpperCase() === "AWS_PROFILE")) {
    throw new SettingsError(
      "Unset AWS_PROFILE before using S3 identity. Name a separate variable for any profile store.",
    );
  }
  const them = refused.length === 1 ? "it" : "them";
  const step = allowStep(refused);
  const file = settingsPath === undefined ? "the settings file" : settingsPath;
  const shown = refused.map((name) => {
    const now = currentBinding(name, env);
    return now === undefined ? `${name} (${bindingProblem(name, env)})` : bindingWords(now);
  });
  throw new EnvironmentRefusedError(
    `${shown.join(", ")} ${refused.length === 1 ? "is" : "are"} set and not allowed for that value; each can redirect a key or store data, or unwrap the TLS that carries a key. Unset ${them}, or allow ${them} once: call ${step.tool} with ${JSON.stringify(step.arguments)} (${step.command}); a person confirms the values shown in one form, which writes them to environment.allow in ${file}, and a different value is refused again.`,
    step,
  );
}

/** The proxy Assetgrove's own requests go through: `HTTPS_PROXY` and `HTTP_PROXY` as set, and `NO_PROXY`. */
export interface ProxyRoute {
  httpsProxy: string;
  httpProxy: string;
  noProxy: string;
}

/**
 * Whether Assetgrove's own requests go through the proxy the environment names: a route
 * when `HTTPS_PROXY` or `HTTP_PROXY` is set and no TLS or proxy variable is refused: the process
 * holds no key (`keyAttached` only), or the proxy and its certificate are allowed for the values
 * they have now. None when neither is set. With one refused, `refused` names them and there is no
 * route: every command that sends a key refuses first. Node's own `fetch` reads neither variable,
 * so without a route a request bypasses the proxy, and a proxy that attaches a key never sees it.
 */
export function proxyRoute(
  allow: readonly AllowedVariable[] = [],
  env: Env = process.env,
  uses?: EnvUses,
): { route?: ProxyRoute; refused: string[] } {
  const value = (name: string) => setVariants(name, env)[0]?.[1] ?? "";
  const httpsProxy = value("HTTPS_PROXY");
  const httpProxy = value("HTTP_PROXY");
  if (httpsProxy === "" && httpProxy === "") return { refused: [] };
  const tls: readonly string[] = TLS_PROXY_VARIABLES;
  const refused = refusedVariables(allow, env, uses).filter((name) =>
    tls.includes(name.toUpperCase()),
  );
  if (refused.length > 0) return { refused };
  return { route: { httpsProxy, httpProxy, noProxy: value("NO_PROXY") }, refused: [] };
}

/**
 * Whether `route`'s proxy is skipped for `url`, as undici's `EnvHttpProxyAgent` decides it: the
 * URL's scheme has no proxy, or `NO_PROXY` is `*` or names its host (or a parent domain, a leading
 * `.` or `*.` ignored), with the port when the entry gives one.
 */
export function bypassesProxy(route: ProxyRoute, url: URL): boolean {
  const proxy = url.protocol === "https:" ? route.httpsProxy || route.httpProxy : route.httpProxy;
  if (proxy === "") return true;
  const entries = route.noProxy.split(/[,\s]/).filter(Boolean);
  if (entries.length === 0) return false;
  if (route.noProxy === "*") return true;
  const host = url.host.replace(/:\d*$/, "").toLowerCase();
  const port = Number.parseInt(url.port, 10) || (url.protocol === "https:" ? 443 : 80);
  return entries.some((entry) => {
    const parsed = /^(.+):(\d+)$/.exec(entry);
    const name = (parsed ? parsed[1]! : entry).replace(/^\*?\./, "").toLowerCase();
    if (parsed && Number.parseInt(parsed[2]!, 10) !== port) return false;
    return host === name || host.endsWith(`.${name}`);
  });
}

const keySendRefusal = new AsyncLocalStorage<EnvironmentRefusedError>();

/**
 * Runs `fn` where no key may be sent: a dry run in an environment `checkEnvironment`
 * refuses runs, and `refuseKeySend` throws `refusal` inside it.
 */
export function withoutKeySends<T>(refusal: EnvironmentRefusedError, fn: () => T): T {
  return keySendRefusal.run(refusal, fn);
}

/**
 * Throws the refusal of the enclosing `withoutKeySends`, if any: called before a free read that
 * sends a key, such as a plan step's account check, so a dry run that would send one still refuses.
 */
export function refuseKeySend(): void {
  const refusal = keySendRefusal.getStore();
  if (refusal !== undefined) throw refusal;
}

/**
 * The environment without the variables `names`, matched case-insensitively (the Windows
 * environment is case-insensitive): what a command a developer wrote is started with, so it never
 * holds a key.
 */
export function withoutVariables(names: Iterable<string>, env: Env = process.env): Env {
  const removed = new Set([...names].map((name) => name.toUpperCase()));
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !removed.has(name.toUpperCase())),
  );
}

/** The environment with Git told to take no optional lock, so a read such as `ls-files` writes nothing in `.git`. */
export function gitReadOnlyEnv(env: Env = process.env): Env {
  return { ...env, GIT_OPTIONAL_LOCKS: "0" };
}

/**
 * The environment a `git` store call starts from: Git told never to prompt, with `extra` laid
 * over it.
 */
export function gitStoreEnv(extra: Env = {}, env: Env = process.env): Env {
  return { ...env, GIT_TERMINAL_PROMPT: "0", ...extra };
}

/** `$ASSETGROVE_CONFIG` when set (empty counts as unset). */
export function configOverride(env: Env = process.env): string | undefined {
  return env["ASSETGROVE_CONFIG"] || undefined;
}

/** The environment with `$ASSETGROVE_CONFIG` set to `path`, to load a settings file in trial. */
export function withConfigOverride(path: string, env: Env = process.env): Env {
  return { ...env, ASSETGROVE_CONFIG: path };
}

/** `$XDG_CONFIG_HOME` or `~/.config`; `%APPDATA%` on Windows. */
export function configHome(env: Env = process.env, platform: string = process.platform): string {
  if (platform === "win32" && env["APPDATA"] && isAbsolute(env["APPDATA"])) return env["APPDATA"];
  const xdg = env["XDG_CONFIG_HOME"];
  if (platform !== "win32" && xdg && isAbsolute(xdg)) return xdg;
  return join(homeDir(env), platform === "win32" ? join("AppData", "Roaming") : ".config");
}

/** `$XDG_STATE_HOME` or `~/.local/state`; `%LOCALAPPDATA%` on Windows. */
export function stateHome(env: Env = process.env, platform: string = process.platform): string {
  if (platform === "win32" && env["LOCALAPPDATA"] && isAbsolute(env["LOCALAPPDATA"])) {
    return env["LOCALAPPDATA"];
  }
  const xdg = env["XDG_STATE_HOME"];
  if (platform !== "win32" && xdg && isAbsolute(xdg)) return xdg;
  return join(
    homeDir(env),
    platform === "win32" ? join("AppData", "Local") : join(".local", "state"),
  );
}

/** The user's home directory: `$HOME`, else `%USERPROFILE%`, else the system's answer. */
export function homeDir(env: Env = process.env): string {
  const home = env["HOME"] || env["USERPROFILE"];
  return home && isAbsolute(home) ? home : homedir();
}

/**
 * Points `$ASSETGROVE_CONFIG` at `settingsPath` and unsets `$ASSETGROVE_WORK_ITEM` and every
 * refused variable (in either spelling), so a command run in this process reads only that settings
 * file; returns a function that puts back what each held. The test kit's temporary project
 * (src/testing/project.ts) holds the environment so while it is open.
 */
export function isolateForSettings(settingsPath: string, env: Env = process.env): () => void {
  const saved = {
    config: env["ASSETGROVE_CONFIG"],
    workItem: env["ASSETGROVE_WORK_ITEM"],
    refused: new Map<string, string | undefined>(),
  };
  env["ASSETGROVE_CONFIG"] = settingsPath;
  delete env["ASSETGROVE_WORK_ITEM"];
  for (const name of REFUSED_VARIABLES)
    for (const variant of [name, name.toLowerCase()]) {
      if (!saved.refused.has(variant)) saved.refused.set(variant, env[variant]);
      delete env[variant];
    }
  return () => {
    if (saved.config === undefined) delete env["ASSETGROVE_CONFIG"];
    else env["ASSETGROVE_CONFIG"] = saved.config;
    if (saved.workItem === undefined) delete env["ASSETGROVE_WORK_ITEM"];
    else env["ASSETGROVE_WORK_ITEM"] = saved.workItem;
    for (const [variant, value] of saved.refused) {
      if (value === undefined) delete env[variant];
      else env[variant] = value;
    }
  };
}

/**
 * Replaces the variables of `env` (the process environment) with `next`'s, in place, or keeps them
 * when `next` is absent; returns a function that puts back what `env` held before. The test kit's
 * `cli()` (src/testing/cli.ts) runs one command line in process so.
 */
export function replaceEnv(next: Env | undefined, env: Env = process.env): () => void {
  const saved = { ...env };
  const assign = (values: Env) => {
    for (const name of Object.keys(env)) if (!(name in values)) delete env[name];
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete env[name];
      else env[name] = value;
    }
  };
  if (next !== undefined) assign({ ...next });
  return () => assign(saved);
}

/** Only the CLI search path, user configuration and system directories. */
export function soundEnvironment(source: Env = process.env): Env {
  const { HOME, USERPROFILE, SystemRoot, APPDATA, LOCALAPPDATA, XDG_CONFIG_HOME } = source;
  return {
    HOME,
    USERPROFILE,
    SystemRoot,
    APPDATA,
    LOCALAPPDATA,
    XDG_CONFIG_HOME,
    PATH: searchPath(source),
    CODEX_HOME: harnessConfigEnv(source).CODEX_HOME,
  };
}
