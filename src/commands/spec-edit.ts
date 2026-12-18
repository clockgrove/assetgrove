import { confirmedEdit } from "../confirmed-edit.ts";
import { SpecFieldError, planSpecEdit, specEditRequest } from "../spec-edit.ts";
import type { SpecChange } from "../spec-edit.ts";
import { refusal } from "./result.ts";
import { defineCommand } from "./types.ts";

interface SpecEditArgs {
  spec: string;
  field: string;
  value?: string;
  remove?: boolean;
  preview?: boolean;
}

function changeOf(args: SpecEditArgs): SpecChange {
  if (args.remove === true) {
    if (args.value !== undefined)
      throw new SpecFieldError("value", "give exactly one of --value and --remove");
    return { field: args.field, remove: true };
  }
  if (args.value === undefined)
    throw new SpecFieldError("value", "give exactly one of --value and --remove");
  try {
    return { field: args.field, value: JSON.parse(args.value) as unknown };
  } catch (error) {
    throw new SpecFieldError("value", "--value must be JSON, such as '\"large\"' or 64", {
      cause: error,
    });
  }
}

export const specEditCommand = defineCommand<SpecEditArgs>({
  name: "spec-edit",
  tool: "spec_edit",
  summary: "set or remove one field of an asset spec, keeping the file's formatting",
  details: `Sets the dotted --field (fields.size, frames.width; a digit indexes an array) of the
spec JSON to --value (JSON text: '"large"', 64), or removes it with --remove. Only the lines the
edit changes change: indentation, line endings and the other fields stay.

It returns the exact change (changes, diff) and writes it only after a person confirms it (exit 8
confirmation_required until an MCP form, the terminal or assetgrove confirm <id> does; settings and
delegations never answer it). --preview returns the change and writes nothing, asking no one.`,
  input: {
    type: "object",
    properties: {
      spec: { type: "string", description: "the asset spec JSON file", placeholder: "<spec.json>" },
      field: {
        type: "string",
        description: "the dotted path of the field, such as fields.size",
        placeholder: "<path>",
      },
      value: {
        type: "string",
        description: 'the new value, as JSON text ("large" with its quotes, 64, true, [1,2])',
        placeholder: "<json>",
      },
      remove: { type: "boolean", description: "remove the field instead of setting it" },
      preview: { type: "boolean", description: "return the change and write nothing" },
    },
    required: ["spec", "field"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "target" },
  confirm: "write",
  personOnly: true,
  async run(args, ctx) {
    try {
      const change = changeOf(args);
      const plan = await planSpecEdit(args.spec, change, ctx.extensions);
      return await confirmedEdit({
        plan,
        request: specEditRequest(plan, change),
        key: "spec",
        ctx,
        preview: args.preview === true,
      });
    } catch (error) {
      if (error instanceof SpecFieldError)
        return refusal("invalid_input", error.message, { field: error.field }, error.message);
      throw error;
    }
  },
});
