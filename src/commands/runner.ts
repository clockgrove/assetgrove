import { parseArgs } from "node:util";
import type { ParseArgsOptionsConfig } from "node:util";
import type { ValidateFunction } from "ajv";
import type { Ajv2020 } from "ajv/dist/2020.js";
import {
  EnvironmentRefusedError,
  refusedVariables,
  SettingsError,
  withoutKeySends,
} from "../env.ts";
import { EXIT, InputError } from "../errors.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import { checkTrackedKeys } from "../guard.ts";
import { localLeftOut, localReads, withLocalScope } from "../local-use.ts";
import { markProjectBible } from "../local-marks.ts";
import { redact } from "../redact.ts";
import { executeRun } from "../runs/execute.ts";
import { DEFAULT_ROUND } from "../runs/plan.ts";
import { canSpend, checkContextEnvironment, contextUses } from "./context.ts";
import { failureOutcome } from "./result.ts";
import type {
  CommandSpec,
  JsonSchemaObject,
  JsonSchemaProperty,
  Outcome,
  RunContext,
} from "./types.ts";

type Args = Record<string, unknown>;

/** The CLI flag of an input property: its kebab-case name (`identityMode` is `--identity-mode`). */
export function flagName(property: string): string {
  return property.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** The input properties a command takes as flags: every property that is not a positional. */
export function flagProperties(spec: CommandSpec): [string, JsonSchemaProperty][] {
  const positional = new Set((spec.positionals ?? []).map((p) => p.name));
  return Object.entries(spec.input.properties).filter(
    ([name, property]) => !positional.has(name) && property.toolOnly !== true,
  );
}

/** Every flag a command accepts on the command line, `--help` and (unless it opts out) `--json`. */
export function cliFlags(spec: CommandSpec): string[] {
  return [
    ...flagProperties(spec).map(([name]) => flagName(name)),
    ...(spec.json === false ? [] : ["json"]),
    "help",
  ];
}

function parseOptions(spec: CommandSpec): ParseArgsOptionsConfig {
  const options: ParseArgsOptionsConfig = {};
  for (const [name, property] of flagProperties(spec)) {
    options[flagName(name)] =
      property.type === "boolean"
        ? { type: "boolean" }
        : property.type === "array"
          ? { type: "string", multiple: true }
          : { type: "string" };
  }
  if (spec.json !== false) options["json"] = { type: "boolean" };
  options["help"] = { type: "boolean" };
  return options;
}

/** A command-line string as the number its property declares. */
function coerce(flag: string, property: JsonSchemaProperty, raw: string): unknown {
  if (property.type === "object") {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new InputError(`--${flag} must be a JSON object, got "${raw}"`);
    }
  }
  if (property.type !== "number" && property.type !== "integer") return raw;
  const n = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(n)) {
    throw new InputError(`--${flag} must be a number, got "${raw}"`);
  }
  if (property.type === "integer" && (!Number.isInteger(n) || n < (property.minimum ?? -Infinity)))
    throw new InputError(
      `--${flag} must be a whole number${property.minimum !== undefined ? ` of ${property.minimum} or more` : ""}, got "${raw}"`,
    );
  return n;
}

/** A command line's arguments as the command's input, and whether it asked for help. */
export function parseCommandLine(spec: CommandSpec, argv: string[]): { args: Args; help: boolean } {
  const positionals = spec.positionals ?? [];
  const parsed = parseArgs({
    args: argv,
    options: parseOptions(spec),
    strict: true,
    allowPositionals: positionals.length > 0,
    tokens: true,
  });
  const help = parsed.values["help"] === true;
  for (const name of spec.once ?? []) {
    const flag = flagName(name);
    const given = parsed.tokens.filter((t) => t.kind === "option" && t.name === flag).length;
    if (given > 1) throw new InputError(`--${flag} is given ${given} times; give it once`);
  }
  const args: Args = {};
  // With --help the command only prints its usage, as before: no option is coerced or checked.
  if (help) return { args, help };
  for (const [name, property] of flagProperties(spec)) {
    const value = parsed.values[flagName(name)];
    if (value !== undefined)
      args[name] = typeof value === "string" ? coerce(flagName(name), property, value) : value;
  }
  const rest = [...parsed.positionals];
  for (const p of positionals) {
    if (rest.length === 0) break;
    args[p.name] = p.variadic ? rest.splice(0) : rest.shift();
  }
  if (rest.length > 0) throw new InputError(`unexpected argument "${rest[0]}"`);
  return { args, help };
}

let ajv: Ajv2020 | undefined;

/**
 * The input schema's validator: AJV's 2020-12 engine with ajv-formats, built as the MCP SDK builds
 * its default validator (the versions it bundles, its options and its `errorsText` message), so
 * the CLI and MCP refuse the same input with the same words. Imported on first use, so commands
 * that validate nothing never load it.
 */
async function inputValidator(schema: CommandSpec["input"]): Promise<ValidateFunction> {
  if (ajv === undefined) {
    const [{ Ajv2020 }, formats] = await Promise.all([
      import("ajv/dist/2020.js"),
      import("ajv-formats"),
    ]);
    // ajv-formats is CommonJS: its plugin is both module.exports and module.exports.default.
    const addFormats = formats.default.default;
    ajv ??= new Ajv2020({
      strict: false,
      validateFormats: true,
      validateSchema: false,
      allErrors: true,
    });
    addFormats(ajv);
  }
  return ajv.compile(schema);
}

/**
 * Checks a command's input: every required option present and not empty, then the whole object
 * against the spec's input schema through the JSON Schema validator the MCP SDK uses.
 */
export async function validateArgs(spec: CommandSpec, args: Args): Promise<void> {
  const missing = (spec.input.required ?? []).filter(
    (name) => args[name] === undefined || args[name] === "",
  );
  if (missing.length > 0) {
    throw new InputError(
      `missing required option ${missing.map((n) => `--${flagName(n)}`).join(", ")}`,
    );
  }
  const validate = await inputValidator(spec.input);
  if (!validate(args)) {
    throw new InputError(`invalid ${spec.name} input: ${ajv!.errorsText(validate.errors)}`);
  }
}

/** The commands whose target the tracked-key guard checks before they write into it. */
const GUARDED_TARGETS: ReadonlySet<string> = new Set(["pick", "write_families"]);

/**
 * The free commands that still send a key, by name, with the actions that do (every action when
 * null): the provider readings of `spend check` and `spend reconcile`.
 */
const KEY_READINGS: ReadonlyMap<string, readonly string[] | null> = new Map([
  ["spend", ["check"]],
  ["spend reconcile", null],
]);

/**
 * Whether this call can spend: a paid command under these settings, taking its plan step (find
 * and search index only with a hosted embedder, find only when it embeds).
 */
function spends(spec: CommandSpec, args: Args, ctx: RunContext): boolean {
  return canSpend(spec, ctx) && (spec.planned?.(args, ctx) ?? true);
}

/** The commands that open the store `storage.store` names. */
const STORE_COMMANDS: ReadonlySet<string> = new Set([
  "storage push",
  "storage fetch",
  "storage evict",
  "storage whoami",
  "storage prune",
]);

/**
 * Whether a call can send a key: a paid call that is not a dry run, or a free one that reads the
 * provider. A dry run's plan step sends one only to read an account, which `refuseKeySend` guards.
 */
function sendsKey(spec: CommandSpec, args: Args, ctx: RunContext): boolean {
  if (spends(spec, args, ctx)) return args["dryRun"] !== true;
  if (!KEY_READINGS.has(spec.name)) return false;
  const actions = KEY_READINGS.get(spec.name);
  return actions === null || actions === undefined || actions.includes(String(args["action"]));
}

/**
 * Validates a command's input and runs it; a thrown error becomes its refusal outcome. A command
 * that can send a key first refuses an environment its settings do not allow (exit 2
 * `settings_invalid`); a dry run sends none, so it runs with the refusal as its `environment`
 * notice, unless its plan step would read an account with a key or the search store is remote. A
 * paid command then refuses a key in a tracked file of the working directory's repository (exit 2
 * `key_tracked`); pick and write-families refuse a key in a tracked file of their target's
 * repository. A command that needs the search slot exits 2
 * `extension_unavailable` while no loaded extension fills it, and checks the environment too.
 * The command's log is redacted.
 */
export async function runCommand(spec: CommandSpec, args: Args, ctx: RunContext): Promise<Outcome> {
  return withLocalScope(spec.name, async () => {
    // The project's own bible marks images local for every command, named or not.
    const target = (args as { target?: unknown }).target;
    await markProjectBible(typeof target === "string" ? target : undefined);
    const outcome = await runInScope(spec, args, ctx);
    // Provenance of the images marked `use: local` the command read, by sha256, and of
    // those it left out of what it sent rather than refusing (a hosted search index).
    const local = localReads();
    const leftOut = localLeftOut();
    if (local.length === 0 && leftOut.length === 0) return outcome;
    return {
      ...outcome,
      fields: {
        ...outcome.fields,
        ...(local.length > 0 && { localImages: local }),
        ...(leftOut.length > 0 && !("leftOut" in outcome.fields) && { leftOut }),
      },
    };
  });
}

async function runInScope(spec: CommandSpec, args: Args, ctx: RunContext): Promise<Outcome> {
  try {
    const guard = { settings: ctx.settings, ...(ctx.env && { env: ctx.env }) };
    if (spec.requires === "search") {
      (ctx.extensions ?? CORE_REGISTRY).requireSearch(spec.name);
      // The object store's variables could redirect index data (design section 7.2).
      checkContextEnvironment(ctx);
    }
    // A store command sends its store's credentials to an s3 store: the variables that redirect them are refused.
    if (STORE_COMMANDS.has(spec.name) && contextUses(ctx).remoteStore) checkContextEnvironment(ctx);
    // The server starts in any environment: each of its tool calls that sends a key checks it.
    if (spec.name !== "mcp" && sendsKey(spec, args, ctx)) checkContextEnvironment(ctx);
    // A dry run sends no key: a refused environment is a notice, and its plan step
    // refuses only if it would read an account with a key. With a remote store its near-match
    // search could read redirected index data, so the refusal stands.
    const dryRun = args["dryRun"] === true && spends(spec, args, ctx);
    const refusal = dryRun ? environmentRefusal(ctx) : undefined;
    if (refusal !== undefined && contextUses(ctx).remoteStore) throw refusal;
    if (spends(spec, args, ctx)) checkTrackedKeys(process.cwd(), guard);
    await validateArgs(spec, args);
    if (spec.tool !== null && GUARDED_TARGETS.has(spec.tool) && typeof args["target"] === "string")
      checkTrackedKeys(args["target"], guard);
    const logged: RunContext = { ...ctx, log: (message) => ctx.log(redact(message)) };
    if (
      spec.plan !== undefined &&
      args["dryRun"] !== true &&
      (spec.planned?.(args, logged) ?? true)
    )
      return await planned(spec, args, logged);
    if (refusal === undefined) return await spec.run(args, logged);
    const outcome = await withoutKeySends(refusal, () => spec.run(args, logged));
    return outcome.error === undefined ? withEnvironmentNotice(outcome, refusal, ctx) : outcome;
  } catch (error) {
    return errorOutcome(error);
  }
}

/** The refusal `checkContextEnvironment` would throw; undefined when the environment is allowed. */
function environmentRefusal(ctx: RunContext): EnvironmentRefusedError | undefined {
  try {
    checkContextEnvironment(ctx);
    return undefined;
  } catch (error) {
    if (error instanceof EnvironmentRefusedError) return error;
    throw error;
  }
}

/**
 * A dry run's outcome with the refusal it was spared as a notice: `environment {refused, notice,
 * fix}`, and the notice as the text's last line.
 */
function withEnvironmentNotice(
  outcome: Outcome,
  refusal: EnvironmentRefusedError,
  ctx: RunContext,
): Outcome {
  const refused = refusedVariables(ctx.settings.environment.allow, ctx.env, contextUses(ctx));
  const notice = `a dry run sends no key, so it ran; a run that sends one exits 2 settings_invalid: ${refusal.message}`;
  return {
    ...outcome,
    fields: { ...outcome.fields, environment: { refused, notice, fix: refusal.fix } },
    human: `${outcome.human}\nnotice: ${notice}`,
  };
}

/**
 * A paid command's real run (design sections 6 and 9): its free plan step, then the executor
 * (src/runs/execute.ts) runs it in its run directory `<runs>/r-<16 hex>/`, given to the command
 * as `ctx.run`, resuming from the run's journal or returning a finished run.
 */
async function planned(spec: CommandSpec, args: Args, ctx: RunContext): Promise<Outcome> {
  const plan = await spec.plan!(args, ctx);
  const own = args["providerScript"];
  const script = typeof own === "string" ? own : ctx.providerScript;
  const prior = spec.priorConfirmation;
  const outcome = await executeRun({
    command: spec.name,
    plan,
    ctx,
    round: typeof args["round"] === "number" ? args["round"] : DEFAULT_ROUND,
    ...(typeof args["workItem"] === "string" && { workItem: args["workItem"] }),
    ...(typeof args["profile"] === "string" && { profile: args["profile"] }),
    ...(prior && { prior: () => prior(args, ctx, plan) }),
    run: (runCtx) => spec.run(args, runCtx),
    toOutcome: errorOutcome,
    ...(spec.replayFinished === false && { replayFinished: false }),
    ...(script !== undefined && { providerScript: script }),
  });
  if (spec.replayed && outcome.exitCode === 0 && outcome.fields["reused"] === true)
    await spec.replayed(args, outcome.fields);
  return outcome;
}

/** The outcome of a thrown error; a settings refusal keeps its own code, `settings_invalid`. */
export function errorOutcome(error: unknown): Outcome {
  if (error instanceof SettingsError) {
    return {
      exitCode: EXIT.settings_invalid,
      fields: {},
      human: "",
      error: {
        code: "settings_invalid",
        message: error.message,
        ...(error instanceof EnvironmentRefusedError && { fix: error.fix }),
      },
    };
  }
  return failureOutcome(error);
}

/**
 * Input properties no tool accepts: the scripted provider and routes come from the server, a dry
 * run is the CLI's. `json` and `help` are CLI flags, not properties. A property marked `cliOnly`
 * is left out too.
 */
export const CLI_ONLY_PROPERTIES: readonly string[] = ["providerScript", "dryRun", "routes"];

/** A tool's input schema: the command's input without the CLI-only properties or help placeholders. */
export function toolInputSchema(spec: CommandSpec): JsonSchemaObject {
  const properties: Record<string, JsonSchemaProperty> = {};
  for (const [name, property] of Object.entries(spec.input.properties)) {
    if (CLI_ONLY_PROPERTIES.includes(name) || property.cliOnly) continue;
    const listed = { ...property };
    delete listed.placeholder;
    delete listed.toolOnly;
    properties[name] = listed;
  }
  const required = (spec.input.required ?? []).filter(
    (n) => !CLI_ONLY_PROPERTIES.includes(n) && !spec.input.properties[n]?.cliOnly,
  );
  return {
    type: "object",
    properties,
    ...(required.length > 0 && { required }),
    additionalProperties: false,
  };
}

function valueHint(name: string, property: JsonSchemaProperty): string {
  if (property.type === "boolean") return "";
  const hint =
    property.placeholder ??
    (property.default !== undefined ? String(property.default) : `<${flagName(name)}>`);
  return ` ${hint}${property.type === "array" ? "..." : ""}`;
}

/** A command's help, derived from its spec: the usage line, summary, details and every option. */
export function commandUsage(spec: CommandSpec): string {
  const required = new Set(spec.input.required ?? []);
  const flags = flagProperties(spec);
  const positionals = (spec.positionals ?? []).map((p) => {
    const property = spec.input.properties[p.name];
    return `${property?.placeholder ?? `<${p.name}>`}${p.variadic ? "..." : ""}`;
  });
  const usage = [
    `Usage: assetgrove ${spec.name}`,
    ...positionals,
    ...flags.filter(([n]) => required.has(n)).map(([n, p]) => `--${flagName(n)}${valueHint(n, p)}`),
    ...flags
      .filter(([n]) => !required.has(n))
      .map(([n, p]) => `[--${flagName(n)}${valueHint(n, p)}]`),
    ...(spec.json === false ? [] : ["[--json]"]),
  ].join(" ");
  const options = [
    ...flags.map(([n, p]) => [`--${flagName(n)}${valueHint(n, p)}`, p.description] as const),
    ...(spec.json === false
      ? []
      : ([["--json", "print exactly one JSON document on stdout"]] as const)),
    ["--help", "print this usage"] as const,
  ];
  const width = Math.max(...options.map(([flag]) => flag.length));
  return [
    usage,
    "",
    `${spec.summary[0]!.toUpperCase()}${spec.summary.slice(1)}.`,
    ...(spec.details ? ["", spec.details] : []),
    "",
    "Options:",
    ...options.map(([flag, text]) => `  ${flag.padEnd(width)}  ${text}`),
  ].join("\n");
}

/** The commands a context offers: every core command, and each slot command whose slot is filled. */
export function availableCommands(
  all: readonly CommandSpec[],
  extensions: { search?: unknown } | undefined,
): CommandSpec[] {
  return all.filter((c) => c.requires !== "search" || extensions?.search !== undefined);
}
