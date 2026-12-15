import { InputError } from "../errors.ts";
import { canSpend } from "./context.ts";
import { runCommand, toolInputSchema, validateArgs } from "./runner.ts";
import type { CommandSpec, Outcome, RunContext } from "./types.ts";
import { defineCommand } from "./types.ts";

interface EstimateArgs {
  command: string;
  args?: Record<string, unknown>;
  workItem?: string;
  providerScript?: string;
}

/**
 * The paid command an estimate names; a free or unknown command, or one that spends nothing under
 * these settings (find and search index with the local model), is invalid input.
 */
async function paidCommand(name: string, ctx: RunContext): Promise<CommandSpec> {
  // Loaded when called: the registry imports this module, and the commands that plan through it.
  const { commands } = await import("./registry.ts");
  const spec = commands.find((c) => c.name === name || (c.tool !== null && c.tool === name));
  if (spec === undefined) throw new InputError(`unknown command "${name}"`);
  if (!canSpend(spec, ctx) || spec.plan === undefined)
    throw new InputError(`${spec.name} spends nothing, so it has no estimate`);
  return spec;
}

/**
 * A paid command's `--dry-run` outcome from its tool arguments (`given`), with the scripted
 * provider and work item filled in as a tool call's are: what `estimate` returns, and what a spend
 * batch plans each of its runs with (src/commands/spend-batch.ts).
 */
export async function estimateOutcome(
  command: string,
  given: unknown,
  ctx: RunContext,
  fill: { workItem?: string | undefined; providerScript?: string | undefined } = {},
): Promise<{ spec: CommandSpec; outcome: Outcome }> {
  const spec = await paidCommand(command, ctx);
  if (given === null || typeof given !== "object" || Array.isArray(given))
    throw new InputError("--args must be a JSON object");
  const args = given as Record<string, unknown>;
  // The arguments are the command's tool arguments: no CLI-only option such as --dry-run.
  await validateArgs({ ...spec, input: toolInputSchema(spec) }, args);
  // A call that takes no plan step spends nothing (find without --outliers, local model).
  if (spec.planned?.(args, ctx) === false)
    throw new InputError(`${spec.name} spends nothing, so it has no estimate`);
  const workItem = fill.workItem ?? ctx.workItem;
  const providerScript = fill.providerScript ?? ctx.providerScript;
  const properties = spec.input.properties;
  const outcome = await runCommand(
    spec,
    {
      ...(providerScript !== undefined && "providerScript" in properties && { providerScript }),
      ...(workItem !== undefined && "workItem" in properties && { workItem }),
      ...args,
      dryRun: true,
    },
    ctx,
  );
  return { spec, outcome };
}

export const estimateCommand = defineCommand<EstimateArgs>({
  name: "estimate",
  tool: "estimate",
  summary: "run a paid command's free plan step and return what its --dry-run prints",
  details: `Runs the plan step of a paid command with its arguments (--args, a JSON object of the
command's tool arguments) and returns the same document as that command's --dry-run: its jobs,
forecast, cap, whether it is paid, input hashes, request digest and run directory, under that
command's name. Makes no
provider call, adds no ledger entry and writes nothing. A call that spends nothing under these
settings has no estimate and exits 2: a free or unknown command, find and search index with the
local model, except find with --outliers, which asks paid style-outlier decisions.`,
  input: {
    type: "object",
    properties: {
      command: {
        type: "string",
        description: "the paid command to estimate",
        placeholder: "<command>",
      },
      args: {
        type: "object",
        description: "the command's arguments, as its tool takes them",
        placeholder: "<json>",
      },
      workItem: {
        type: "string",
        description: "the work item the spend ledger counts against",
        placeholder: "<label>",
      },
      providerScript: {
        type: "string",
        description: "answer every model call from this module instead of a provider",
        placeholder: "<module>",
      },
    },
    required: ["command"],
    additionalProperties: false,
  },
  positionals: [{ name: "command" }],
  effect: { readOnly: true, spends: "never", writes: "none" },
  async run(args, ctx) {
    // The document is that command's --dry-run document, its name included (design section 5).
    const { spec, outcome } = await estimateOutcome(args.command, args.args ?? {}, ctx, args);
    return { ...outcome, command: spec.name };
  },
});
