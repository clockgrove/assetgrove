import { resolve } from "node:path";
import { InputError } from "../errors.ts";
import { readJson } from "../json.ts";
import type { Rig } from "../puppet/runtime.ts";
import { editPuppet } from "../puppet/store.ts";
import { defineCommand } from "./types.ts";

interface Edit {
  run: string;
  rig?: string;
  path?: string;
  value?: string;
}

function changeAt(path: string, value: string) {
  const steps = path.split(".");
  let replacement: unknown;
  try {
    replacement = JSON.parse(value);
  } catch {
    throw new InputError("Expected a JSON value for --value");
  }
  return (rig: Rig) => {
    let parent: unknown = rig;
    for (const [index, key] of steps.entries()) {
      if (
        !parent ||
        typeof parent !== "object" ||
        (!Object.prototype.propertyIsEnumerable.call(parent, key) &&
          !(
            index === 2 &&
            steps.length === 3 &&
            steps[0] === "parts" &&
            (key === "size" || key === "offsets")
          ))
      )
        throw new InputError("Expected an existing rig path");
      const record = parent as Record<string, unknown>;
      if (index === steps.length - 1) record[key] = replacement;
      else parent = record[key];
    }
  };
}

export const puppetEditCommand = defineCommand<Edit>({
  name: "puppet-edit",
  tool: "puppet_edit",
  summary: "edit a puppet rig and redraw the review for free",
  details: "Use --rig FILE or set a value with --path parts.0.rest --value 15.",
  input: {
    type: "object",
    properties: {
      run: { type: "string", description: "puppet run directory" },
      rig: { type: "string", description: "edited rig JSON file" },
      path: { type: "string", description: "dot-separated keys and zero-based array indices" },
      value: { type: "string", description: "replacement value as JSON" },
    },
    required: ["run"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "runs" },
  async run({ run, rig, path, value }) {
    let change: Rig | ((rig: Rig) => void);
    if (rig !== undefined && path === undefined && value === undefined) {
      change = (await readJson<Rig>(rig)).value;
      if (!change) throw new InputError("Expected an edited rig");
    } else if (rig === undefined && path !== undefined && value !== undefined)
      change = changeAt(path, value);
    else throw new InputError("Use --rig or both --path and --value");
    const fields = await editPuppet(resolve(run), change);
    return {
      exitCode: 0,
      fields,
      human: [fields.review, fields.animation, ...fields.warnings].join("\n"),
    };
  },
});
