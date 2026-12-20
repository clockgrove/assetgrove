import type { Env } from "../env.ts";
import type { ErrorCode } from "../errors.ts";
import type { Confirmation } from "../approvals.ts";
import type { ConfirmPort } from "../confirm/prompt.ts";
import type { ExtensionRegistry } from "../extensions/registry.ts";
import type { Settings } from "../settings.ts";
import type { PromptPolicyRecord } from "../policy/text.ts";
import type { TermsProblem } from "../origin.ts";
import type { WorkPlan } from "../runs/plan.ts";

export type { PlanJob, WorkPlan } from "../runs/plan.ts";

/** What running a command can do: whether it only reads, whether it spends, and where it writes. */
export interface Effect {
  readOnly: boolean;
  spends: "never" | "always" | "conditional";
  writes: "none" | "runs" | "out" | "target" | "settings" | "state";
  /**
   * The options that make an otherwise read-only call write (storage whoami's `probeWrite`): a
   * read-only MCP server leaves them out of the tool, and elsewhere the tool is not read-only.
   */
  writesWith?: readonly string[];
}

/** A JSON Schema for one property of a command's input. */
export interface JsonSchemaProperty {
  type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  description: string;
  /** A list's items: strings, or (for a tool-only list) objects of their own schema. */
  items?:
    | { type: "string" }
    | {
        type: "object";
        properties: Record<
          string,
          {
            type: "string" | "number" | "boolean" | "object";
            description: string;
            minimum?: number;
          }
        >;
        required?: string[];
        additionalProperties: false;
      };
  /** The value the command uses when the option is absent; shown in help, applied by the command. */
  default?: string | number | boolean;
  minimum?: number;
  /** How help shows the value, for example `<spec.json>`; defaults to `<name>`. */
  placeholder?: string;
  /** True when only the CLI takes the option: the command's tool leaves it out of its schema. */
  cliOnly?: true;
  /** True when only the tool takes the option: the command line has no flag for it. */
  toolOnly?: true;
}

/** A command's input: an object schema whose properties are its options and positionals. */
export interface JsonSchemaObject {
  type: "object";
  properties: Record<string, JsonSchemaProperty>;
  required?: string[];
  additionalProperties: false;
}

/** What a run of a command is given besides its arguments. */
export interface RunContext {
  /**
   * Aborted to stop the run in-process (an MCP task's cancellation); the run starts no new paid
   * call after it and ends exit 4 as a stop does.
   */
  signal?: AbortSignal;
  /** The developer settings, loaded for each CLI command and MCP tool call (src/commands/context.ts). */
  settings: Settings;
  /**
   * Core and the extensions the settings list, loaded with the settings (src/extensions/registry.ts);
   * core alone when absent.
   */
  extensions?: ExtensionRegistry;
  /** Receives log lines; the CLI sends them to stderr. */
  log: (message: string) => void;
  /** The environment the refusal rule reads; the process environment when absent. */
  env?: Env;
  /** The MCP server's --provider-script, given to each tool call of a command that takes one. */
  providerScript?: string;
  /** The MCP server's --work-item, given to each tool call that names no work item. */
  workItem?: string;
  /** A channel to ask a person (the CLI's inline TTY prompt); absent when no one can be asked. */
  prompt?: ConfirmPort;
  /** The MCP client's name on a tool call, which a delegated confirmation names; absent on the CLI. */
  client?: string;
  /** Set on an MCP tool call: the command runs in the server's own process. */
  via?: "mcp";
  /**
   * The run of a paid command's real run: its directory `<runs>/r-<16 hex>/`, where the runner has
   * written `request.json`, and the WorkPlan its plan step returned. `promptPolicy` is the record
   * after the run's prompt-policy check (with `fallback` when the command must use its template's
   * prompt in place of the compiler's).
   */
  run?: { dir: string; plan: WorkPlan; promptPolicy?: PromptPolicyRecord };
  /**
   * Where a paid run reports its progress while a client is connected (the MCP server's
   * `notifications/progress` for a request that carries a progressToken).
   */
  progress?: (update: { progress: number; total: number; message: string }) => void;
  /**
   * Called once a run is on disk and running. The MCP server uses it to name a run that is still
   * going when it answers early; the CLI sets none.
   */
  runStarted?: (run: { runId: string; runDir: string }) => void;
  /**
   * Where a command's machine-readable events go while it runs (the CLI's `--json` writes each as
   * one JSON line on stderr, stdout keeping its one result document); absent when no one reads them.
   */
  events?: (event: Record<string, unknown>) => void;
}

/** A refusal's code and message; a spend-limit refusal also names the limit and its numbers. */
export interface Failure {
  code: ErrorCode;
  message: string;
  /** For `invalid_input` from a request that would send an image marked `use: local`: each such image, with its sha256, source, command and route. */
  localImages?: import("../local-use.ts").RefusedLocalImage[];
  /** For `invalid_input` from look-dev's stop before the repaint: its cause and the files to look at. */
  lookdevStop?: import("../model3d/lookdev/stop.ts").LookDevStop;
  /** For `format_unsupported`: why the format line was refused (`missing`, `too_old`, `too_new`, `unknown`). */
  reason?: string;
  /**
   * For `settings_invalid` from a refused environment variable: the one step that allows it, a
   * `settings_change` call with `allowEnvironment` (its tool, arguments and command line).
   */
  fix?: { tool: string; arguments: Record<string, unknown>; command: string };
  /** For exit 8: what a person must confirm, and how (design section 7). */
  confirmation?: Confirmation;
  /** For a `storage_*` code: the store, the operation and the identity it acted as. */
  store?: string;
  operation?: string;
  identity?: string;
  /** For `storage_denied` from a call that cannot tell a missing object from a refused one. */
  mayBeAbsent?: true;
  /** For `storage_failed` when the s3 SDK is not installed: its packages and the install command. */
  packages?: Array<{ name: string; version: string }>;
  install?: string;
  /** For `handoff_check_failed` (preset, problem) and `library_check_failed` (file, code): each problem a hand-off preset's check found (design section 14). */
  problems?: Array<{ preset?: string; problem?: string; file?: string; code?: string }>;
  /**
   * For `invalid_input` from a template value that is undefined and not optional: the template
   * (for example `manifest` or `layout.media`), the field and, for a whole value, its `?` form.
   */
  template?: { name: string; field: string; optional?: string };
  /**
   * For `license_refused` by a third-party origin's terms: each permission they do not give, its
   * answer and its outcome (`forbidden`, `unstated-no`, or `question`: the developer must record
   * yes or no).
   */
  terms?: Array<Omit<TermsProblem, "reason">>;
  /** For `prompt_refused`: the policy check that refused the prompt. */
  policy?: PromptPolicyRecord;
  /**
   * For `route_unavailable` under settings with no provider entry: the provider ids to declare
   * first with `settings change`, as init's settings step names them.
   */
  providerIds?: string[];
  limit?: {
    name: string;
    workItem?: string;
    /** For the project limit: the target profile's file it counts. */
    target?: string;
    limitUsd: number;
    spentUsd: number;
    requestedUsd: number;
    ledger: string;
  };
  /** For `cap_refused` under a profile's `spend.projectLimitUsd`: the target's total against it. */
  project?: import("../spend.ts").ProjectSpend;
}

/** What a command produced: the JSON fields, the human summary and an optional refusal. */
export interface Outcome {
  exitCode: number;
  fields: Record<string, unknown>;
  human: string;
  error?: Failure;
  /** The command that answered, when not the one that ran: estimate answers as the paid command. */
  command?: string;
}

/** One command, declared once: its input schema and effect, and how it runs. */
export interface CommandSpec<A = Record<string, unknown>> {
  name: string;
  /** The MCP tool that serves this command, or null when no tool does. */
  tool: string | null;
  summary: string;
  details: string;
  input: JsonSchemaObject;
  positionals?: { name: string; variadic?: boolean }[];
  /**
   * Input properties whose flag a command line may give only once: a repeat is refused rather
   * than collapsed to its last value (edit-track's edit flags).
   */
  once?: readonly string[];
  effect: Effect;
  confirm?: "spend" | "pick" | "write" | "settings";
  /**
   * The calls only a person may confirm (never settings or a delegation): `true` for every call,
   * or the values of the `action` argument that are. A tool whose every call is person-only stays
   * marked as requiring the person under any settings; a tool with only some person-only actions
   * is marked by its `confirm` alone, so its other actions stay open, and its person-only
   * actions ask the person when called.
   */
  personOnly?: true | readonly string[];
  /**
   * The extension slot the command needs (design section 7.1): while it is empty, help and the
   * tool list leave the command out and a call exits 2 `extension_unavailable`.
   */
  requires?: "search";
  /**
   * True when a listed pack that cannot load is reported by the command (doctor's prerequisites)
   * rather than refused before it runs (`extensions.unloaded`).
   */
  reportsPacks?: true;
  /**
   * True when the command runs on the MCP server's own thread, not its work thread, because it
   * reads the calls that server holds (src/runs/tasks.ts).
   */
  serverThread?: boolean;
  /** False when the command prints no JSON document (it takes no --json). Defaults to true. */
  json?: false;
  /** The free plan step of a paid command: no provider call, no ledger entry (design section 6). */
  plan?(args: A, ctx: RunContext): Promise<WorkPlan>;
  /**
   * Whether this call takes the plan step and runs through the executor; always when absent. A
   * command that pays only in some calls (find and search index with a hosted embedder) runs the
   * others directly, with no run directory.
   */
  planned?(args: A, ctx: RunContext): boolean;
  /**
   * Whether the command can spend under these settings; always when absent. Find and search index
   * spend only with a hosted embedder: with the local model they take neither the tracked-key
   * guard nor the paid tool annotations.
   */
  spendsWith?(ctx: RunContext): boolean;
  /**
   * False when a finished run of the same digest runs again (in its run directory, the journal
   * answering every call it holds) instead of being returned as it ended. Search's index is a
   * projection that can be deleted or changed, so its finished runs are not replayed.
   */
  replayFinished?: false;
  /**
   * Puts back what a finished run left outside its run directory (its effect can be deleted) when
   * the executor returns that run as it ended (`reused: true`); it makes no provider call.
   */
  replayed?(args: A, fields: Record<string, unknown>): Promise<void>;
  /**
   * An earlier request's confirmation that covers this one (design section 7: apply uses its
   * plan's record while every input hash matches and its forecast is at or under the confirmed
   * one); undefined when none does, and this request asks under its own digest.
   */
  priorConfirmation?(
    args: A,
    ctx: RunContext,
    plan: WorkPlan,
  ): Promise<import("../types.ts").ConfirmationRecord | undefined>;
  run(args: A, ctx: RunContext): Promise<Outcome>;
}

/**
 * Declares a command with its typed arguments; the registry holds every command at one type. The
 * runner validates the arguments against `input` before `run` sees them.
 */
export function defineCommand<A>(spec: CommandSpec<A>): CommandSpec {
  return spec as unknown as CommandSpec;
}
