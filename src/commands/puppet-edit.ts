import { resolve } from "node:path";
import { InputError } from "../errors.ts";
import { faultLabels } from "../puppet/labels.ts";
import { editPuppet } from "../puppet/store.ts";
import { type Rig } from "../puppet/runtime.ts";
import { defineCommand } from "./types.ts";

interface Edit {
  run: string;
  joint?: keyof Rig["joints"];
  x?: number;
  y?: number;
}

export const puppetEditCommand = defineCommand<Edit>({
  name: "puppet-edit",
  tool: "puppet_edit",
  summary: "move a puppet joint, then check and redraw for free",
  details:
    "Set --joint with --x and --y in the approved frame, in pixels. Replaces the run's review.",
  input: {
    type: "object",
    properties: {
      run: { type: "string", description: "puppet run directory" },
      joint: {
        type: "string",
        description: "neck, shoulder, elbow, hand, hip, knee, foot, farShoulder, farHip or tail",
      },
      x: { type: "number", description: "joint x from left" },
      y: { type: "number", description: "joint y from top" },
    },
    required: ["run", "joint", "x", "y"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "runs" },
  async run({ run, joint, x, y }) {
    const fields = await editPuppet(resolve(run), (rig, parts) => {
      if (
        joint !== undefined &&
        Object.hasOwn(rig.joints, joint) &&
        x !== undefined &&
        y !== undefined
      ) {
        const image = parts.body;
        if (!(Math.abs(x) <= 2 * image.width && Math.abs(y) <= 2 * image.height))
          throw new InputError("Place the pin within twice the part dimensions");
        const { shoulder, farShoulder } = rig.joints;
        if (
          !rig.quadruped &&
          joint === "shoulder" &&
          shoulder.x === farShoulder.x &&
          shoulder.y === farShoulder.y
        )
          rig.joints.farShoulder = { x, y };
        rig.joints[joint] = { x, y };
      } else throw new InputError("Set a known --joint with --x and --y");
    });
    return {
      exitCode: 0,
      fields,
      human: [
        fields.review,
        fields.animation,
        ...faultLabels(fields.rig, fields.faults),
        ...fields.warnings,
      ].join("\n"),
    };
  },
});
