import { archiveStagedRun } from "../runs/execute.ts";
import { declarationOption } from "../inputs.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import { renderSprite } from "../sprite/render.ts";
import { defineCommand } from "./types.ts";

interface RenderSpriteArgs {
  model: string;
  spec: string;
  profile: string;
  runs?: string;
  digitalSourceType?: string;
}

export const renderSpriteCommand = defineCommand<RenderSpriteArgs>({
  name: "render-sprite",
  tool: "render_sprite",
  summary:
    "stage a sprite rendered from a 3D model at the profile's fixed camera, with no model call",
  details: `Draws a .glb with Assetgrove's own renderer at the camera the target profile declares (parallel
projection, yaw, elevation, pixels per unit, a fixed light), applies the profile's style (palette,
crisp edges, binary alpha) and stages the result as candidate c1 in a run directory a \`pick\` can
take: a still at the rest pose, or a strip of the clip named the spec's animationFamily. The
candidate records the model in provenance (editableSource) and where the model's ground point falls
in the frame (fields.groundPoint, also fields.anchor). A model that does not fit the frame at the
profile's scale is refused, never scaled. Take the source type from --digital-source-type, else the
one the .glb embeds, else it stays undeclared and pick refuses it. Calls no model and spends nothing.`,
  input: {
    type: "object",
    properties: {
      model: { type: "string", description: "the .glb file", placeholder: "<model.glb>" },
      spec: {
        type: "string",
        description: "the still or sprite-strip spec",
        placeholder: "<spec.json>",
      },
      profile: {
        type: "string",
        description: "the target profile, with a camera",
        placeholder: "<profile.json>",
      },
      runs: { type: "string", description: "where runs are staged", default: ".assetgrove/runs" },
      digitalSourceType: {
        type: "string",
        description: "the IPTC digital source type to declare",
        placeholder: "<IPTC code or URI>",
      },
    },
    required: ["model", "spec", "profile"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "runs" },
  async run(args, ctx) {
    const declared = declarationOption(args.digitalSourceType);
    const { run, runDir, candidate, groundPoint } = await renderSprite({
      model: args.model,
      spec: args.spec,
      profile: args.profile,
      runsDir: args.runs ?? ".assetgrove/runs",
      traits: ctx.extensions ?? CORE_REGISTRY,
      ...(declared !== undefined && { digitalSourceType: declared }),
    });
    return {
      exitCode: 0,
      fields: {
        runDir,
        runId: run.runId,
        ...(await archiveStagedRun(ctx, runDir)),
        candidate: candidate.id,
        sha256: candidate.sha256,
        groundPoint,
      },
      human: [
        `staged ${candidate.id} rendered from ${args.model} in ${runDir}; ground point ${groundPoint.x},${groundPoint.y}`,
        `pick it with: assetgrove pick --run ${runDir} --candidate ${candidate.id} --target <dir>`,
      ].join("\n"),
    };
  },
});
