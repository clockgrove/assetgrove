import { dirname, resolve } from "node:path";
import { adapterOf, CORE_ADAPTERS, type ProviderAdapter } from "./providers/adapter.ts";
import type { ProviderSettings } from "./settings.ts";
import { claudeCloudSession, keyValue, SDK_KEY_ENV, type Env } from "./env.ts";
import { CORE_PACKAGE, coreVersion } from "./extensions/version.ts";
import { harnessConfigPath, type HarnessConfigEnv } from "./harness-config.ts";

export const HARNESSES = [
  "claude-code",
  "claude-code-cloud",
  "copilot-cli",
  "codex",
  "other",
] as const;
export type Harness = (typeof HARNESSES)[number];

export const PROJECT_SCOPE =
  "The command line and NODE_OPTIONS cannot be defended from inside the process, so a project-scope harness config is code the developer reviews; register the server at user scope.";

export interface KeyRules {
  /** Entries for `permissions.deny` in the harness's user settings. */
  permissionsDeny?: string[];
  /** Paths for the sandbox's filesystem `denyRead`. */
  sandboxDenyRead?: string[];
  /** Paths for the sandbox's filesystem `denyWrite`. */
  sandboxDenyWrite?: string[];
  /** Hosts that must not appear in the sandbox's network allowlist. */
  providerHosts?: string[];
  /** Hosts the cloud environment's network access must allow. */
  allowedHosts?: string[];
}

/** A file in the game repository a key step has the agent write, path relative to its root. */
export interface ProjectFile {
  path: string;
  json: Record<string, unknown>;
}

export interface KeyStep {
  id: string;
  title: string;
  text: string;
  rules?: KeyRules;
  /** The reconnect or restart the harness needs before the server sees a new key. */
  reconnect?: string;
  /** The assetgrove CLI command (after the bin name) that does the step, when one does. */
  command?: string;
  /** Config keys the step sets in the harness's config file, each with its value. */
  settings?: Record<string, boolean>;
  /** The repository file the step adds, with what it holds. */
  projectFile?: ProjectFile;
}

export interface KeyRecipe {
  harness: Harness;
  steps: KeyStep[];
  limits: string[];
}

export interface KeyDirs {
  configDir?: string;
  stateDir?: string;
  /** The variables that move a harness's user configuration (`harnessConfigEnv`). */
  env?: HarnessConfigEnv;
}

/** The installed bin: an npm install ships `dist`, not `src`. `<game>` is the game's absolute path. */
const BIN = "<game>/node_modules/@clockgrove/assetgrove/dist/cli.js";
const REGISTER = `node ${BIN} mcp`;
const CHECK_DOCS = "If a command has changed, check the harness's current docs.";

/**
 * One provider `init` lists: the host its calls reach, its key variable (null: it takes no key) and
 * whether the platform can attach its key.
 */
export interface ListedProvider {
  id: string;
  /** The API host, which a network secret names. */
  host: string | null;
  /** Every host its calls reach: the API host, then the hosts results download from. */
  hosts: string[];
  keyEnv: string | null;
  keyAttachable: boolean;
}

/** The key variables and provider ids `init` lists, which the key steps name. */
export interface ListedKeys {
  keyEnvs: string[];
  providerIds: string[];
  /** Every provider listed (default: the adapters `providerIds` names). */
  providers?: ListedProvider[];
}

const DEFAULT_LISTED: ListedKeys = {
  keyEnvs: ["VERCEL_AI_GATEWAY_API_KEY"],
  providerIds: ["vercel-ai-gateway"],
};

/** Where each listed provider's key budget is set, and whether Assetgrove can read it back. */
const KEY_BUDGETS: Record<string, string> = {
  "vercel-ai-gateway":
    "For the gateway key, set it in the Vercel dashboard (AI Gateway, API keys). Its period is daily, weekly, monthly or none, each resetting at midnight UTC (weekly on Monday, monthly on the first). It is a soft cap: the request that crosses it completes, then the key gets HTTP 402 quota_for_entity_exceeded (cap_refused). A change takes up to about five minutes. Assetgrove cannot read the budget with the gateway key, so nothing checks or waits on it.",
  openrouter:
    "For the OpenRouter key, set its credit limit and its reset (daily, weekly, monthly or none) on its page at openrouter.ai (Settings, API keys). Assetgrove reads it back with the key itself: settings check and spend check verify the declared key-budget or name the difference.",
};

function budgetAt(providerIds: readonly string[]): string {
  return providerIds
    .flatMap((id) => (KEY_BUDGETS[id] === undefined ? [] : [` ${KEY_BUDGETS[id]}`]))
    .join("");
}

function names(items: readonly string[]): string {
  return items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function keysCommand(harness: Harness, listed: ListedKeys): string {
  return listed.providerIds.length === 0
    ? `keys --harness ${harness}`
    : `keys --harness ${harness} --providers ${listed.providerIds.join(",")}`;
}

function keysText(harness: Harness, file: string, listed: ListedKeys): string {
  return `In your own terminal (not the agent's), run \`npx assetgrove ${keysCommand(harness, listed)}\` from the game repository: it asks for ${names(listed.keyEnvs)} without echo and writes the server's user-scope registration (${file}) with them in its env. No key goes on a command line.`;
}

const AGENT_HOLDS_SHELL =
  "The agent holds a shell: these controls stop an over-eager or drifting agent, and text in shared files that tries to steer one, not an agent set on getting round them. The hard money limit is the provider's.";

function providerHosts(adapters: readonly ProviderAdapter[]): string[] {
  return [...new Set(adapters.flatMap((adapter) => adapter.fixedHosts))];
}

/**
 * A Claude Code absolute-path rule: `//` then the path with forward slashes. A Windows drive is
 * its letter alone (`C:\Users` is `//c/Users`), as
 * https://code.claude.com/docs/en/permissions documents.
 */
function absolute(path: string): string {
  const posix = plain(path).replace(/^([A-Za-z]):/, (_, drive: string) => drive.toLowerCase());
  return `//${posix.replace(/^\/+/, "")}`;
}

function plain(dir: string): string {
  return dir.replaceAll("\\", "/").replace(/\/+$/, "");
}

/** The harness's user config file: `~/<usual>`, or its full path when `variable` moves it. */
function userFile(
  harness: "claude-code" | "codex",
  variable: "CLAUDE_CONFIG_DIR" | "CODEX_HOME",
  usual: string,
  env: HarnessConfigEnv = {},
): string {
  return env[variable] ? plain(resolve(harnessConfigPath(harness, env))) : `~/${usual}`;
}

/** The Claude Code rule pattern of one file: `~/…` as it is, else its absolute path. */
function filePattern(file: string): string {
  return file.startsWith("~/") ? file : absolute(file);
}

function claudeCode(
  dirs: KeyDirs,
  adapters: readonly ProviderAdapter[],
  listed: ListedKeys,
): KeyRecipe {
  const file = userFile("claude-code", "CLAUDE_CONFIG_DIR", ".claude.json", dirs.env);
  const settingsFile = dirs.env?.["CLAUDE_CONFIG_DIR"]
    ? `${dirname(file)}/settings.json`
    : "~/.claude/settings.json";
  const configDir = dirs.configDir ?? "<configDir>";
  const stateDir = dirs.stateDir ?? "<stateDir>";
  const pattern = (dir: string, placeholder: string) =>
    dir === placeholder ? `//${placeholder}/**` : `${absolute(dir)}/**`;
  const configPattern = pattern(configDir, "<configDir>");
  const statePattern = pattern(stateDir, "<stateDir>");
  const hosts = providerHosts(adapters);
  return {
    harness: "claude-code",
    steps: [
      {
        id: "claude-code.user-scope",
        title: "Enter the key hidden to register at user scope",
        text: `${keysText("claude-code", file, listed)} ${CHECK_DOCS}`,
        command: keysCommand("claude-code", listed),
        reconnect:
          "Quit and start Claude Code again: a running session does not load the new registration or keys.",
      },
      {
        id: "claude-code.plugin-registered",
        title: "Give a plugin-registered server the key as a sensitive plugin option",
        text: 'If a plugin registers the server, the plugin declares an option in its manifest userConfig with sensitive: true and substitutes ${user_config.<KEY>} into its MCP server env, for example "env": { "VERCEL_AI_GATEWAY_API_KEY": "${user_config.ai_gateway_api_key}" }. Claude Code keeps a sensitive value in the platform\'s secure credential store, never in settings.json or the project. Set it with /plugin configure <plugin> (or Configure options on the plugin in /plugin), or from your own terminal with claude plugin configure <plugin>@<marketplace> --values-stdin and a JSON object on stdin, so it stays out of shell history. Closing /plugin after saving runs /reload-plugins, which reconnects the plugin\'s server with the new env. After claude plugin configure, or in the desktop app, the Agent SDK or claude -p, where /reload-plugins does not reconnect plugin MCP servers, restart Claude Code. A plugin whose MCP config has no such option cannot carry a key: register at user scope (claude-code.user-scope) and disable the plugin\'s server.',
        reconnect:
          "Closing /plugin after saving runs /reload-plugins; after claude plugin configure, or outside an interactive terminal, restart Claude Code.",
      },
      {
        id: "claude-code.deny-read",
        title: "Deny the agent reads of the harness config, configDir and stateDir",
        text: `In ${settingsFile} add the Read deny rules and the sandbox filesystem denyRead paths, so the agent's tools and its sandboxed shell cannot read the key from ${file} or the developer's settings and ledger.`,
        rules: {
          permissionsDeny: [
            `Read(${filePattern(file)})`,
            `Read(${configPattern})`,
            `Read(${statePattern})`,
          ],
          sandboxDenyRead: [file, plain(configDir), plain(stateDir)],
        },
      },
      {
        id: "claude-code.deny-edit",
        title: "Deny the agent edits to configDir and stateDir",
        text: `In ${settingsFile} add the Edit deny rules, so the agent cannot raise its own caps or rewrite the spend ledger.`,
        rules: { permissionsDeny: [`Edit(${configPattern})`, `Edit(${statePattern})`] },
      },
      {
        id: "claude-code.no-provider-hosts",
        title: "Keep provider hosts out of the sandbox network allowlist",
        text: `Do not allow ${hosts.join(", ")} in the sandbox's network settings, so a shell the agent starts cannot call a provider with a key. The server runs outside the sandbox.`,
        rules: { providerHosts: hosts },
      },
      {
        id: "claude-code.shell-env",
        title: "Keep the key out of the agent's shell",
        text: "Do not export the key from a shell profile the agent's shell starts with; it lives only in the server's env.",
      },
    ],
    limits: [
      AGENT_HOLDS_SHELL,
      "Deny rules and the sandbox bind the harness's tools and the shell it starts. A shell outside them is not stopped.",
      PROJECT_SCOPE,
    ],
  };
}

/** The providers listed, from `listed.providers`, else the adapters `listed.providerIds` names. */
function listedProviders(
  adapters: readonly ProviderAdapter[],
  listed: ListedKeys,
): ListedProvider[] {
  return (
    listed.providers ??
    listed.providerIds.flatMap((id) => {
      const adapter = adapters.find((a) => a.id === id);
      return adapter === undefined
        ? []
        : [
            {
              id,
              host: adapter.fixedHosts[0] ?? null,
              hosts: [...adapter.fixedHosts],
              keyEnv: adapter.defaultKeyEnv ?? null,
              keyAttachable: adapter.keyAttachable === true,
            },
          ];
    })
  );
}

/** The `.mcp.json` entry that starts this version's server with npx. */
export function mcpJson(version = coreVersion() ?? "<version>"): Record<string, unknown> {
  return {
    mcpServers: {
      assetgrove: {
        command: "npx",
        args: ["-y", "-p", `${CORE_PACKAGE}@${version}`, "assetgrove", "mcp"],
      },
    },
  };
}

function claudeCodeCloud(
  dirs: KeyDirs,
  adapters: readonly ProviderAdapter[],
  listed: ListedKeys,
): KeyRecipe {
  const configDir = dirs.configDir ?? "<configDir>";
  const stateDir = dirs.stateDir ?? "<stateDir>";
  const pattern = (dir: string, placeholder: string) =>
    dir === placeholder ? `//${placeholder}/**` : `${absolute(dir)}/**`;
  const configPattern = pattern(configDir, "<configDir>");
  const statePattern = pattern(stateDir, "<stateDir>");
  const providers = listedProviders(adapters, listed);
  const keyed = providers.filter((p) => p.keyEnv !== null);
  const attachable = keyed.filter((p) => p.keyAttachable && p.host !== null);
  const unattachable = keyed.filter((p) => !p.keyAttachable);
  const hosts = [...new Set(providers.flatMap((p) => p.hosts))];
  const secretHosts = [...new Set(attachable.map((p) => p.host!))];
  const canAttach = adapters.filter((a) => a.keyAttachable === true).map((a) => a.id);
  const secrets =
    attachable.length === 0
      ? `None of the listed providers can run with a key the platform attaches (only ${names(canAttach)} can).`
      : `In the cloud environment's settings, add each key as a network secret for its provider's host, secret type Bearer (header Authorization, prefix Bearer): ${names(attachable.map((p) => `${p.host} (${p.id})`))}. Set keyAttached: true on ${attachable.length === 1 ? "that provider's entry" : "each of those providers' entries"} in the developer settings (claude-code-cloud.setup-script). Anthropic's agent proxy adds the key to each request after it leaves the session's VM, so neither Assetgrove nor the agent holds it.`;
  const without =
    unattachable.length === 0
      ? ""
      : ` ${names(unattachable.map((p) => p.id))} cannot run with an attached key: ${unattachable.length === 1 ? "its key" : "their keys"} would sit in the session's environment, where paid runs are unsupported (paid-runs), so use ${unattachable.length === 1 ? "it" : "them"} from a local session.`;
  return {
    harness: "claude-code-cloud",
    steps: [
      {
        id: "claude-code-cloud.key-budget",
        title: "Set the key's own budget first, from your own machine",
        text: `Before ${names(listed.keyEnvs)} reach any session, give each key a budget at its provider, from your own machine; no key goes on a command line.${budgetAt(listed.providerIds)} This budget is what bounds spend across sessions: the agent holds no provider credentials to change it, and Assetgrove's own record ends with each session. Declare it in the settings as the provider's limit, kind key-budget, with its amount and period; a key that has a budget already needs nothing more.`,
        reconnect: "Start a new session after adding or changing a key's secret.",
      },
      {
        id: "claude-code-cloud.network-secret",
        title: "Keep the key in a network secret, outside the session",
        text: `${secrets}${without} Never put a key in the environment's variables: anyone who uses the environment can read them, and paid runs are then unsupported (init's paid-runs step). Keep ${names(listed.keyEnvs)} out of the checkout and out of any committed file.`,
        reconnect: "Start a new session after changing the secret.",
      },
      {
        id: "claude-code-cloud.allowed-hosts",
        title: "Allow the providers' hosts in the environment's network access",
        text: `In the cloud environment's network access, allow ${names(hosts)}, the hosts the listed providers' calls reach (init's providers[].hosts: each API, then the hosts its results download from), beside the default allowed domains, which hold the npm registry npx needs. A call to a host not allowed fails with CONNECT tunnel failed, response 403; a download names its host when it fails, so a provider's storage that moves (another region) is allowed from that message.`,
        rules: { allowedHosts: hosts },
        reconnect: "Start a new session after changing the network access.",
      },
      {
        id: "claude-code-cloud.plugin-registered",
        title: "A plugin-registered server needs no key setting",
        text: "A plugin's server runs in the session like any other, so the network secret reaches its requests the same way (claude-code-cloud.network-secret); there is no plugin setting. After changing the secret, start a new session.",
        reconnect: "Start a new session after changing the secret.",
      },
      {
        id: "claude-code-cloud.setup-script",
        title: "Write the settings from the environment's setup script",
        text: `The environment's setup script, which only the person edits, runs as root before each session and writes the developer settings outside the checkout (${plain(configDir)}/settings.json): the provider's keyAttached and key-budget limit, and the caps. It needs no environment.allow: with keyAttached the process holds no key, so the session's proxy and certificate variables are not refused, and Assetgrove's requests go through the proxy, which attaches the key. A delegation ({by, scopes}) the person chooses goes there too: within its scopes the agent's own call answers a spend or pick confirmation, the one way to confirm without a form.`,
      },
      {
        id: "claude-code-cloud.deny-rules",
        title: "Deny the agent the settings and the ledger in the repository's Claude settings",
        text: "A cloud session with one repository reads the repository's .claude/settings.json. Add the Read and Edit deny rules, and turn on the sandbox with configDir and stateDir in sandbox.filesystem.denyRead and denyWrite and allowUnsandboxedCommands false, so the agent's tools and shell cannot read the settings, raise a cap or rewrite the ledger. Review the file as code.",
        rules: {
          permissionsDeny: [
            `Read(${configPattern})`,
            `Read(${statePattern})`,
            `Edit(${configPattern})`,
            `Edit(${statePattern})`,
          ],
          sandboxDenyRead: [plain(configDir), plain(stateDir)],
          sandboxDenyWrite: [plain(configDir), plain(stateDir)],
        },
        settings: { "sandbox.enabled": true, "sandbox.allowUnsandboxedCommands": false },
      },
      {
        id: "claude-code-cloud.mcp-server",
        title: "Register the server in the repository's .mcp.json, then start one new session",
        text: "Add the assetgrove entry of projectFile to mcpServers in the repository's .mcp.json (project scope: review it as code), pinned to this version, and commit it on the setup branch. Do this before any paid step or confirmation: only the MCP tools show forms, which a person answers in the Claude app, and over the CLI a confirmation needs a terminal (exit 8). The server starts only in a session that begins with the file, and a new session starts from a fresh clone, so files the branch does not hold (.assetgrove/runs/, photos sent in the chat) stay behind.",
        projectFile: { path: ".mcp.json", json: mcpJson() },
        reconnect:
          "Start one new session on the branch that holds .mcp.json, after the environment steps.",
      },
    ],
    limits: [
      AGENT_HOLDS_SHELL,
      `The proxy attaches the key to every request from the session for ${names(secretHosts)}, so a shell the agent starts can still spend on the key without Assetgrove; the key's own budget (claude-code-cloud.key-budget) is the limit.`,
      "Whether the deny rules and the sandbox bind the agent in a cloud session is proven only by the probe in docs/cloud-sessions.md run there.",
      "The local spend record (stateDir) ends with the session: Assetgrove's caps apply within one session, and across sessions only the key's budget bounds spend.",
      PROJECT_SCOPE,
    ],
  };
}

type RecipeOf = (
  dirs: KeyDirs,
  adapters: readonly ProviderAdapter[],
  listed: ListedKeys,
) => KeyRecipe;

const RECIPES: Record<Harness, RecipeOf> = {
  "claude-code": claudeCode,
  "claude-code-cloud": claudeCodeCloud,
  "copilot-cli": (dirs, _adapters, listed) => {
    const configDir = plain(dirs.configDir ?? "<configDir>");
    return {
      harness: "copilot-cli",
      steps: [
        {
          id: "copilot-cli.user-scope",
          title: "Enter the key hidden to register in ~/.copilot/mcp-config.json",
          text: `${keysText("copilot-cli", "~/.copilot/mcp-config.json", listed)} The entry it writes has command node, args ["${BIN}", "mcp"] and an env holding ${names(listed.keyEnvs)}. ${CHECK_DOCS}`,
          command: keysCommand("copilot-cli", listed),
          reconnect: "Run /restart, or quit and start copilot again.",
        },
        {
          id: "copilot-cli.plugin-registered",
          title: "Do not rely on a plugin to carry the key",
          text: "Copilot CLI plugins declare no secret setting, so there is no way to give a plugin-registered server the key outside the agent's reach. Register the server yourself at user scope (copilot-cli.user-scope) and disable the plugin's server in /mcp. Then run /restart (or quit and start copilot again) so the server sees the key. /mcp reload also exists, but its behaviour is undocumented, so do not rely on it.",
          reconnect: "Run /restart, or quit and start copilot again.",
        },
        {
          id: "copilot-cli.deny-read",
          title: "Deny the agent's shell reads of the MCP config and configDir",
          text: `In ~/.copilot/settings.json turn the sandbox on (sandbox.enabled: true, or /sandbox enable), add ~/.copilot/mcp-config.json and ${configDir} to sandbox.userPolicy.filesystem.deniedPaths, and set sandbox.allowBypass to false, since by default a blocked command can re-run unsandboxed. Without this the agent's shell can read both. --deny-tool read(...) covers the read tool; the docs do not say it covers shell commands, so do not rely on it.`,
          rules: { sandboxDenyRead: ["~/.copilot/mcp-config.json", configDir] },
          settings: { "sandbox.enabled": true, "sandbox.allowBypass": false },
        },
        {
          id: "copilot-cli.shell-env",
          title: "Keep the key out of the agent's shell",
          text: "Do not export the key from a shell profile the agent's shell starts with.",
        },
      ],
      limits: [
        AGENT_HOLDS_SHELL,
        "The sandbox is off by default: until copilot-cli.deny-read is applied, the agent's shell can read ~/.copilot/mcp-config.json and configDir.",
        "The agent's shell can reach the provider hosts.",
        PROJECT_SCOPE,
      ],
    };
  },
  codex: (dirs, _adapters, listed): KeyRecipe => {
    const file = userFile("codex", "CODEX_HOME", ".codex/config.toml", dirs.env);
    return {
      harness: "codex",
      steps: [
        {
          id: "codex.user-scope",
          title: `Enter the key hidden to register in ${file}`,
          text: `${keysText("codex", file, listed)} The [mcp_servers.assetgrove] entry it writes has command = "node", args = ["${BIN}", "mcp"] and an env holding ${names(listed.keyEnvs)}. ${CHECK_DOCS}`,
          command: keysCommand("codex", listed),
          reconnect: "Quit and start Codex again; there is no in-session reload.",
        },
        {
          id: "codex.plugin-registered",
          title: "Do not rely on a plugin to carry the key",
          text: `Codex host config cannot set a plugin server's launch settings: plugin manifests own how the MCP server is launched, and host config owns only enablement, auth and tool policy. So there is no way to give a plugin-registered server the key. Turn the plugin's server off in ${file}, keying the plugin by its quoted name@marketplace, for example [plugins."sample@test".mcp_servers.sample] enabled = false, and register it yourself (codex.user-scope). There is no in-session reload: quit and start Codex again.`,
          reconnect: "Quit and start Codex again; there is no in-session reload.",
          settings: { 'plugins."<name>@<marketplace>".mcp_servers.<server>.enabled': false },
        },
        {
          id: "codex.shell-sandbox",
          title: "Keep the shell sandboxed with the network off",
          text: "Run Codex with a sandboxed shell and leave sandbox_workspace_write.network_access off, so the shell cannot reach the provider hosts.",
        },
        {
          id: "codex.shell-env-policy",
          title: "Keep key variables out of the shell",
          text: `Set shell_environment_policy so ${names(listed.keyEnvs)} and the other key variables are not passed to the agent's shell. shell_environment_policy.ignore_default_excludes defaults to true, which keeps variables named KEY, SECRET or TOKEN: set it to false, or filter the key variables by name in shell_environment_policy.filters.`,
          settings: { "shell_environment_policy.ignore_default_excludes": false },
        },
      ],
      limits: [
        AGENT_HOLDS_SHELL,
        `The agent's shell may still read ${file} unless the sandbox hides it, and with the network on it can reach the provider hosts.`,
        PROJECT_SCOPE,
      ],
    };
  },
  other: (_dirs, _adapters, listed) => ({
    harness: "other",
    steps: [
      {
        id: "other.user-scope",
        title: "Register at user scope with the key in the server's env",
        text: `Register ${REGISTER} in the harness's user-level config file by editing it, with ${names(listed.keyEnvs)} in the server's env. Never put a key on a command line. ${CHECK_DOCS}`,
        reconnect: "Restart the harness, or reconnect the server the way the harness offers.",
      },
      {
        id: "other.plugin-registered",
        title: "Give a plugin-registered server the key",
        text: "Assetgrove knows no general way. If the harness substitutes a secret plugin setting into the server's env, use it; otherwise register at user scope (other.user-scope) and disable the plugin's server. Then restart the harness or reconnect the server the way the harness offers, so the server sees the key.",
        reconnect: "Restart the harness, or reconnect the server the way the harness offers.",
      },
      {
        id: "other.shell-env",
        title: "Keep the key out of the agent's shell",
        text: "Do not export the key from a shell profile the agent's shell starts with.",
      },
    ],
    limits: [
      AGENT_HOLDS_SHELL,
      "Whatever the harness does not deny, the agent's shell can read, including the config file that holds the key.",
      PROJECT_SCOPE,
    ],
  }),
};

/**
 * A harness setup where the probe (docs/cloud-sessions.md#the-probe) cannot pass, so paid runs are
 * unsupported there; init's and doctor's paid-runs check says so when it finds the setup, on the
 * harness named or in a session its documented marker marks (`markedHarness`).
 */
export interface UnsupportedSetup {
  harness: Harness;
  setup: "key-in-environment";
  reason: string;
}

/** A variable a harness's own documentation says marks a session of it, with that page. */
export interface HarnessMarker {
  variable: string;
  value: string;
  source: string;
}

/** The marker of a Claude cloud session (`claudeCloudSession`). */
const CLAUDE_CLOUD_MARKER: HarnessMarker = {
  variable: "CLAUDE_CODE_REMOTE",
  value: "true",
  source: "https://code.claude.com/docs/en/env-vars",
};

/** The harness whose documented marker `env` carries, with the marker; undefined when none does. */
export function markedHarness(env?: Env): { id: Harness; marker: HarnessMarker } | undefined {
  return claudeCloudSession(env)
    ? { id: "claude-code-cloud", marker: CLAUDE_CLOUD_MARKER }
    : undefined;
}

export const UNSUPPORTED_FOR_PAID_RUNS: readonly UnsupportedSetup[] = [
  {
    harness: "claude-code-cloud",
    setup: "key-in-environment",
    reason:
      "a key in the cloud environment's variables is in the session's environment, where anyone who uses the environment, the agent included, can print it",
  },
];

/** What the paid-runs check found for one unsupported setup (init's `paid-runs` step, doctor's `paidRuns`). */
export interface PaidRunsCheck {
  harness: Harness;
  /** How the harness was known: named by the caller, or its marker set as its documentation says. */
  found: "harness" | "marker";
  status: "refused" | "notice";
  detail: string;
}

/**
 * The paid-runs check of each setup `UNSUPPORTED_FOR_PAID_RUNS` lists for `harness`, or for the
 * harness whose marker `env` carries (`markedHarness`): `refused` when any of `keyEnvs` or `SDK_KEY_ENV` is set (the probe cannot
 * pass), else a notice of the setup that would be unsupported. Only presence is read, never a
 * value.
 */
export function paidRunsChecks(
  harness: Harness | undefined,
  keyEnvs: readonly string[],
  env?: Env,
): PaidRunsCheck[] {
  const seen = [...new Set([...keyEnvs, ...SDK_KEY_ENV])].filter(
    (name) => (keyValue(name, env) ?? "") !== "",
  );
  const marked = markedHarness(env);
  return UNSUPPORTED_FOR_PAID_RUNS.flatMap((entry): PaidRunsCheck[] => {
    if (entry.harness !== harness && entry.harness !== marked?.id) return [];
    const where =
      entry.harness === harness || marked === undefined
        ? `on ${entry.harness}`
        : `in this ${entry.harness} session (${marked.marker.variable}=${marked.marker.value}, ${marked.marker.source})`;
    return [
      {
        harness: entry.harness,
        found: entry.harness === harness ? "harness" : "marker",
        ...(seen.length > 0
          ? {
              status: "refused" as const,
              detail: `Paid runs are unsupported ${where}: ${seen.join(", ")} ${seen.length === 1 ? "is" : "are"} in the environment, and ${entry.reason}, so the probe (docs/cloud-sessions.md#the-probe) cannot pass. Remove the key from the environment's variables and keep it in a network secret (${entry.harness}.network-secret).`,
            }
          : {
              status: "notice" as const,
              detail: `Paid runs ${where} are supported only with no key in the session's environment: ${entry.reason}. This environment holds none.`,
            }),
      },
    ];
  });
}

/**
 * The variable an adapter reads its key from under these settings: the `keyEnv` of the first
 * configured provider that uses it, else the adapter's default (as `createProvider` reads it).
 */
export function adapterKeyEnv(
  adapter: ProviderAdapter,
  providers: Readonly<Record<string, ProviderSettings>> = {},
  adapters: readonly ProviderAdapter[] = CORE_ADAPTERS,
): string | undefined {
  for (const [id, entry] of Object.entries(providers)) {
    if (entry.keyEnv !== undefined && adapterOf(id, entry, adapters)?.id === adapter.id)
      return entry.keyEnv;
  }
  return adapter.defaultKeyEnv;
}

/** The sentence naming each pack adapter's key variable; empty when no pack adapter has one. */
function packKeys(
  adapters: readonly ProviderAdapter[],
  providers: Readonly<Record<string, ProviderSettings>>,
): string {
  const core = new Set(CORE_ADAPTERS.map((adapter) => adapter.id));
  const keys = adapters
    .filter((adapter) => !core.has(adapter.id))
    .flatMap((adapter) => {
      const keyEnv = adapterKeyEnv(adapter, providers, adapters);
      return keyEnv === undefined ? [] : [`${keyEnv} (${adapter.id})`];
    });
  return keys.length === 0
    ? ""
    : ` Each pack adapter's key goes in the server's env the same way: ${keys.join(", ")}.`;
}

export function keyRecipe(
  harness: string,
  dirs: KeyDirs = {},
  adapters: readonly ProviderAdapter[] = CORE_ADAPTERS,
  providers: Readonly<Record<string, ProviderSettings>> = {},
  listed: ListedKeys = DEFAULT_LISTED,
): KeyRecipe {
  if (!(HARNESSES as readonly string[]).includes(harness)) {
    throw new Error(`Unknown harness "${harness}". Use one of: ${HARNESSES.join(", ")}.`);
  }
  const recipe = RECIPES[harness as Harness](dirs, adapters, listed);
  const keys = packKeys(adapters, providers);
  const [first] = recipe.steps;
  if (keys !== "" && first) first.text += keys;
  if (first?.reconnect) first.text += ` Then: ${first.reconnect}`;
  return recipe;
}
