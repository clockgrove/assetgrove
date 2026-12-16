import { adapterOf, CORE_ADAPTERS, type ProviderAdapter } from "./providers/adapter.ts";
import type { ProviderSettings } from "./settings.ts";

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
  /** Hosts that must not appear in the sandbox's network allowlist. */
  providerHosts?: string[];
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
}

export interface KeyRecipe {
  harness: Harness;
  steps: KeyStep[];
  limits: string[];
}

export interface KeyDirs {
  configDir?: string;
  stateDir?: string;
}

/** The installed bin: an npm install ships `dist`, not `src`. `<game>` is the game's absolute path. */
const BIN = "<game>/node_modules/@clockgrove/assetgrove/dist/cli.js";
const REGISTER = `node ${BIN} mcp`;
const CHECK_DOCS = "If a command has changed, check the harness's current docs.";

/** The key variables and provider ids `init` lists, which the key steps name. */
export interface ListedKeys {
  keyEnvs: string[];
  providerIds: string[];
}

const DEFAULT_LISTED: ListedKeys = {
  keyEnvs: ["VERCEL_AI_GATEWAY_API_KEY"],
  providerIds: ["vercel-ai-gateway"],
};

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

/** A Claude Code absolute-path rule pattern: `//` then the path with forward slashes. */
function absolute(dir: string): string {
  return `//${dir.replaceAll("\\", "/").replace(/^\/+/, "")}/**`;
}

function plain(dir: string): string {
  return dir.replaceAll("\\", "/").replace(/\/+$/, "");
}

function claudeCode(
  dirs: KeyDirs,
  adapters: readonly ProviderAdapter[],
  listed: ListedKeys,
): KeyRecipe {
  const configDir = dirs.configDir ?? "<configDir>";
  const stateDir = dirs.stateDir ?? "<stateDir>";
  const pattern = (dir: string, placeholder: string) =>
    dir === placeholder ? `//${placeholder}/**` : absolute(dir);
  const configPattern = pattern(configDir, "<configDir>");
  const statePattern = pattern(stateDir, "<stateDir>");
  const hosts = providerHosts(adapters);
  return {
    harness: "claude-code",
    steps: [
      {
        id: "claude-code.user-scope",
        title: "Enter the key hidden to register at user scope",
        text: `${keysText("claude-code", "~/.claude.json", listed)} ${CHECK_DOCS}`,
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
        text: "In ~/.claude/settings.json add the Read deny rules and the sandbox filesystem denyRead paths, so the agent's tools and its sandboxed shell cannot read the key from ~/.claude.json or the developer's settings and ledger.",
        rules: {
          permissionsDeny: [
            "Read(~/.claude.json)",
            `Read(${configPattern})`,
            `Read(${statePattern})`,
          ],
          sandboxDenyRead: ["~/.claude.json", plain(configDir), plain(stateDir)],
        },
      },
      {
        id: "claude-code.deny-edit",
        title: "Deny the agent edits to configDir and stateDir",
        text: "In ~/.claude/settings.json add the Edit deny rules, so the agent cannot raise its own caps or rewrite the spend ledger.",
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

type RecipeOf = (
  dirs: KeyDirs,
  adapters: readonly ProviderAdapter[],
  listed: ListedKeys,
) => KeyRecipe;

const RECIPES: Record<Harness, RecipeOf> = {
  "claude-code": claudeCode,
  "claude-code-cloud": (_dirs, _adapters, listed) => ({
    harness: "claude-code-cloud",
    steps: [
      {
        id: "claude-code-cloud.secret-key",
        title: "Supply the key as a secret in the environment's setup",
        text: `The cloud environment's setup supplies ${names(listed.keyEnvs)} as secrets. Keep them out of the checkout and out of any committed file.`,
        reconnect: "Start a new session after changing the secret.",
      },
      {
        id: "claude-code-cloud.plugin-registered",
        title: "Give a plugin-registered server the key through the environment's secret",
        text: "A plugin's server is started in the session's environment like any other, so it gets the key the environment's setup supplies as a secret (claude-code-cloud.secret-key). There is no separate plugin setting. After changing the secret, start a new session.",
        reconnect: "Start a new session after changing the secret.",
      },
      {
        id: "claude-code-cloud.config-outside-checkout",
        title: "Write settings outside the checkout",
        text: "The setup writes the developer settings to a file outside the checkout and points ASSETGROVE_CONFIG at it. Register the server in the environment's own user-level config; a `.mcp.json` in the checkout is project scope, so review it as code and leave it uncommitted.",
      },
    ],
    limits: [
      AGENT_HOLDS_SHELL,
      "The key is in the session's environment, so the agent's shell can read it. The provider's cap is the limit.",
      PROJECT_SCOPE,
    ],
  }),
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
  codex: (_dirs, _adapters, listed): KeyRecipe => ({
    harness: "codex",
    steps: [
      {
        id: "codex.user-scope",
        title: "Enter the key hidden to register in ~/.codex/config.toml",
        text: `${keysText("codex", "~/.codex/config.toml", listed)} The [mcp_servers.assetgrove] entry it writes has command = "node", args = ["${BIN}", "mcp"] and an env holding ${names(listed.keyEnvs)}. ${CHECK_DOCS}`,
        command: keysCommand("codex", listed),
        reconnect: "Quit and start Codex again; there is no in-session reload.",
      },
      {
        id: "codex.plugin-registered",
        title: "Do not rely on a plugin to carry the key",
        text: "Codex host config cannot set a plugin server's launch settings: plugin manifests own how the MCP server is launched, and host config owns only enablement, auth and tool policy. So there is no way to give a plugin-registered server the key. Turn the plugin's server off in ~/.codex/config.toml, keying the plugin by its quoted name@marketplace, for example [plugins.\"sample@test\".mcp_servers.sample] enabled = false, and register it yourself (codex.user-scope). There is no in-session reload: quit and start Codex again.",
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
      "The agent's shell may still read ~/.codex/config.toml unless the sandbox hides it, and with the network on it can reach the provider hosts.",
      PROJECT_SCOPE,
    ],
  }),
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
