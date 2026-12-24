/**
 * The one RunContext the CLI and the MCP server build: developer settings loaded fresh for each
 * CLI command and each tool call, the log, and the provider options the server was started with.
 */
import { formatLine } from "../formats.ts";
import {
  configOverride,
  checkEnvironment,
  envUses,
  proxyRoute,
  STORE_SECRET_VARIABLES,
} from "../env.ts";
import type { Env, EnvUses } from "../env.ts";
import type { ConfirmPort } from "../confirm/prompt.ts";
import { loadExtensions } from "../extensions/registry.ts";
import { routeRequests } from "../gateway/proxy.ts";
import { createProviders, holdsKey } from "../providers/adapter.ts";
import { registerKeyEnv } from "../redact.ts";
import { storeSecretEnv } from "../storage.ts";
import { loadSettings } from "../settings.ts";
import type { CommandSpec, RunContext } from "./types.ts";

export interface ContextOptions {
  diagnoseMissing?: boolean;
  log: (message: string) => void;
  /** The environment settings are found from; the process environment when absent. */
  env?: Env;
  /** The working directory whose Git top level the settings file may not be inside. */
  cwd?: string;
  /** The command's `--target`, whose project the settings file may not be inside either. */
  target?: string;
  /** The command's input files, whose projects the settings file may not be inside either. */
  inputs?: readonly string[];
  /** The server's --provider-script, given to every tool call that takes one. */
  providerScript?: string;
  /** The server's --work-item, given to every tool call that names none. */
  workItem?: string;
  /** The CLI's inline prompt, given when a person at a TTY (stdin and stderr) can be asked. */
  prompt?: ConfirmPort;
  /** Where each pack's `context.log` writes its lines; this process's stderr when absent. */
  packLog?: (line: string) => void;
  /**
   * Records a listed pack that cannot load on `extensions.unloaded` instead of refusing (the
   * command's `reportsPacks`: doctor).
   */
  tolerantPacks?: boolean;
  /** Let the CLI report unresolved packages and run with the remaining packs. */
  allowMissingPacks?: boolean;
}

/**
 * The arguments that name a directory a command writes into or reads from as a whole: `--target`
 * (pick, write-families) and init's directory.
 */
const TARGET_PROPERTIES: readonly string[] = ["target", "directory"];

/** The arguments that name a file or directory a command reads. */
const INPUT_PROPERTIES: readonly string[] = [
  "albedo",
  "bible",
  "brief",
  "cases",
  "derivation",
  "file",
  "grouping",
  "import",
  "imports",
  "inputs",
  "keyPose",
  "lockBible",
  "model",
  "plan",
  "profile",
  "provenance",
  "providerScript",
  "recipe",
  "recipes",
  "source",
  "sourceProvenance",
  "run",
  "runOptions",
  "selection",
  "sheet",
  "spec",
  "strip",
  "template",
];

/**
 * The paths of a command's arguments whose projects the settings file may not be inside (design
 * section 2): its target and every input file.
 */
export function settingsScope(
  args: Record<string, unknown>,
  command?: string,
): Pick<ContextOptions, "target" | "inputs" | "diagnoseMissing"> {
  const strings = (name: string): string[] => {
    const value = args[name];
    if (typeof value === "string" && value !== "") return [value];
    if (Array.isArray(value))
      return value.filter((v): v is string => typeof v === "string" && v !== "");
    return [];
  };
  const target = TARGET_PROPERTIES.flatMap(strings)[0];
  const inputs = INPUT_PROPERTIES.flatMap(strings);
  const diagnoseMissing =
    command === "mcp" ||
    command === "doctor" ||
    command === "status" ||
    (command === "settings" && args["action"] === "path");
  return {
    ...(diagnoseMissing && { diagnoseMissing }),
    ...(target !== undefined && { target }),
    ...(inputs.length > 0 && { inputs }),
  };
}

export function missingConfig(ctx: RunContext) {
  if (ctx.settings.exists || configOverride(ctx.env) === undefined) return undefined;
  const { path } = ctx.settings;
  const format = formatLine("settings");
  const fix = `The file ASSETGROVE_CONFIG names is missing at ${path}. Create its parent directory and write ${JSON.stringify({ format })} to the file, or unset ASSETGROVE_CONFIG to use the default path. Run assetgrove settings check.`;
  return { path, exists: false, format, fix };
}

/**
 * Loads the developer settings and the extensions they list, and builds the context one command
 * runs in. The CLI builds it once per command and the MCP server once per tool call, so a change
 * to the settings file holds from the next call on.
 */
export async function createRunContext(options: ContextOptions): Promise<RunContext> {
  const settings = loadSettings({
    ...(options.diagnoseMissing && { diagnoseMissing: true }),
    ...(options.env && { env: options.env }),
    ...(options.cwd && { cwd: options.cwd }),
    ...(options.target !== undefined && { target: options.target }),
    ...(options.inputs && { inputs: options.inputs }),
  });
  const extensions = await loadExtensions(settings, options.cwd ?? process.cwd(), options.packLog, {
    ...(options.tolerantPacks && { tolerant: true }),
    ...(options.allowMissingPacks && { allowMissing: new Set(settings.extensions) }),
  });
  // Requests go through the proxy the environment names when nothing refuses it: this
  // process holds no key, or the settings allow the proxy. A command that sends a held key refuses
  // a proxy they do not allow before sending anything.
  const uses = envUses(settings, holdsKey(settings, options.env, extensions.adapters));
  await routeRequests(proxyRoute(settings.environment.allow, options.env, uses).route);
  // Each provider is made by its adapter now, so an adapter-aware refusal (an unknown adapter, a
  // baseURL the adapter does not take) exits 2 settings_invalid before any command runs. When a
  // tolerant load left a pack out, a provider whose adapter that pack may supply is left out too,
  // so the missing pack can be reported before a command asks for that adapter.
  const configured = createProviders(settings, {
    ...(options.env && { env: options.env }),
    adapters: extensions.adapters,
    ...(extensions.unloaded.length > 0 && { skipUnknownAdapters: true }),
  });
  // Every key variable in play is redacted from here on, whether or not a guard runs: each
  // provider's and each adapter's default.
  registerKeyEnv([
    ...configured.flatMap((c) => (c.keyEnv !== undefined ? [c.keyEnv] : [])),
    ...configured.flatMap((c) => c.accountIdEnv ?? []),
    // Each store's secret and session token: redacted, kept from child processes, tracked.
    ...storeSecretEnv(settings.storage?.stores),
    ...STORE_SECRET_VARIABLES,
    ...extensions.adapters.flatMap((a) => (a.defaultKeyEnv !== undefined ? [a.defaultKeyEnv] : [])),
  ]);
  const prompt = options.prompt;
  return {
    settings,
    extensions,
    log: options.log,
    ...(prompt && { prompt }),
    ...(options.providerScript !== undefined && { providerScript: options.providerScript }),
    ...(options.workItem !== undefined && { workItem: options.workItem }),
    ...(options.env && { env: options.env }),
  };
}

/** Whether a command can spend; the environment is checked before every such command. */
export function isPaid(spec: CommandSpec): boolean {
  return spec.effect.spends !== "never";
}

/** What the context's settings use (`envUses`), with whether this process holds a key they send. */
export function contextUses(ctx: RunContext): EnvUses {
  return envUses(ctx.settings, holdsKey(ctx.settings, ctx.env, ctx.extensions?.adapters));
}

/**
 * Throws `settings_invalid` (exit 2) when a variable that can redirect or unwrap TLS is set, there
 * is a held key or remote storage credentials it could redirect, and the settings' `environment.allow` does
 * not list it. Run before every command that can send a key (src/commands/runner.ts).
 */
export function checkContextEnvironment(ctx: RunContext): void {
  checkEnvironment(ctx.settings.environment.allow, ctx.env, contextUses(ctx), ctx.settings.path);
}

/**
 * The check a command that asks its storage store runs first: with a cloud store, the variables that
 * could redirect its credentials are refused (`settings_invalid`), as for `storage push`.
 */
export function checkStoreEnvironment(ctx: RunContext): void {
  if (contextUses(ctx).remoteStore) checkContextEnvironment(ctx);
}
