import { resolve } from "node:path";
import { InputError } from "../errors.ts";
import { faultLabels } from "../puppet/labels.ts";
import { editPuppet } from "../puppet/store.ts";
import { soleProfile } from "../puppet/measure.ts";
import { fitWalk, animalStride, type Limb, type Rig } from "../puppet/runtime.ts";
import { defineCommand } from "./types.ts";

interface Edit {
  run: string;
  joint?: keyof Rig["joints"];
  x?: number;
  y?: number;
  limb?: Limb;
  length?: number;
}

export const puppetEditCommand = defineCommand<Edit>({
  name: "puppet-edit",
  tool: "puppet_edit",
  summary: "move a puppet joint or set a limb length, then check and redraw for free",
  details:
    "Set --joint with --x and --y in body pixels (head and tailPin in their own images), or --limb with --length in pixels. Replaces the run's review.",
  input: {
    type: "object",
    properties: {
      run: { type: "string", description: "puppet run directory" },
      joint: {
        type: "string",
        description: "neck, head, shoulder, farShoulder, hip, farHip, tail or tailPin",
      },
      x: { type: "number", description: "joint x from left" },
      y: { type: "number", description: "joint y from top" },
      limb: { type: "string", description: "arm, forearm, thigh or shin" },
      length: { type: "number", description: "distance between pins" },
    },
    required: ["run"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "runs" },
  async run({ run, joint, x, y, limb, length }) {
    const fields = await editPuppet(resolve(run), (rig, parts) => {
      if (
        joint !== undefined &&
        Object.hasOwn(rig.joints, joint) &&
        limb === undefined &&
        length === undefined &&
        x !== undefined &&
        y !== undefined
      ) {
        const image =
          joint === "head" ? parts.head : joint === "tailPin" ? parts.tail! : parts.body;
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
      } else if (
        limb !== undefined &&
        Object.hasOwn(rig.lengths, limb) &&
        joint === undefined &&
        x === undefined &&
        y === undefined &&
        length !== undefined &&
        length > 0 &&
        length <= 2 * parts[limb].height
      ) {
        rig.lengths[limb] = length;
        if (rig.quadruped) rig.stride = animalStride(rig.lengths);
      } else
        throw new InputError(
          "Set a known --joint with --x and --y or a known --limb with positive --length up to twice its height",
        );
      if (!rig.quadruped && (!rig.walk || limb === "thigh" || limb === "shin"))
        fitWalk(rig, rig.walk?.sole ?? soleProfile(parts.shin));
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
