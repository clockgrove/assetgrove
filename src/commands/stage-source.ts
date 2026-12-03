import { declarationOption, readJson } from "../inputs.ts";
import { CORE_REGISTRY } from "../extensions/registry.ts";
import { parseOrigin } from "../origin.ts";
import { stageSource } from "../source/stage.ts";
import { defineCommand } from "./types.ts";

interface StageSourceArgs {
  source: string;
  spec: string;
  profile: string;
  runs?: string;
  digitalSourceType?: string;
  origin?: string;
}

export const stageSourceCommand = defineCommand<StageSourceArgs>({
  name: "stage-source",
  tool: "stage_source",
  summary:
    "stage a file you already have (an Aseprite source or a still image) as a candidate, with no model call",
  details: `Stages a file the developer already has as one candidate, c1, in a run directory a \`pick\`
can take. Calls no model, needs no key and spends nothing. The spec's kind decides what the file is:

- A strip kind (such as sprite-strip): an Aseprite file. Its layers are composited (normal blend)
  and the frames of the tag named the spec's animationFamily (every frame when the file has no
  tags) are staged as a strip. The provenance records the source file's path and sha256, the tag
  and the frames read, so a pick keeps the lineage.
- A single-frame kind (such as still): a PNG, JPEG or WebP, read by its bytes. Its pixels are staged
  as drawn, as a PNG: no resizing, background removal or model check. The provenance records the
  file's name, sha256 and media type as sourceFile.

The canvas must be the profile's frame size. Declare the source type with --digital-source-type
(for example algorithmicMedia for a script-made image, digitalCreation for a hand-drawn one): an
.aseprite file embeds none, and a still keeps the one it embeds. Undeclared, pick refuses it.
--origin records who made it, as import takes it: human-made with its evidence, or third-party
with its source and licence. Staging the same file again rewrites the same run; an edited file is
a new run.`,
  input: {
    type: "object",
    properties: {
      source: {
        type: "string",
        description: "the file: an .aseprite source, or a PNG, JPEG or WebP still",
        placeholder: "<file>",
      },
      spec: {
        type: "string",
        description: "the spec: a strip kind for Aseprite, a single-frame kind for a still",
        placeholder: "<spec.json>",
      },
      profile: { type: "string", description: "the target profile", placeholder: "<profile.json>" },
      runs: { type: "string", description: "where runs are staged", default: ".assetgrove/runs" },
      digitalSourceType: {
        type: "string",
        description: "the IPTC digital source type to declare",
        placeholder: "<IPTC code or URI>",
      },
      origin: {
        type: "string",
        description: "JSON file recording the file's declared origin: evidence, source and licence",
        placeholder: "<origin.json>",
      },
    },
    required: ["source", "spec", "profile"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "runs" },
  async run(args, ctx) {
    const declared = declarationOption(args.digitalSourceType);
    const origin =
      args.origin === undefined
        ? undefined
        : parseOrigin((await readJson<unknown>(args.origin)).value, args.origin);
    const { run, runDir, candidate, editableSource } = await stageSource({
      source: args.source,
      spec: args.spec,
      profile: args.profile,
      runsDir: args.runs ?? ".assetgrove/runs",
      traits: ctx.extensions ?? CORE_REGISTRY,
      ...(declared !== undefined && { digitalSourceType: declared }),
      ...(origin !== undefined && { origin }),
    });
    const from =
      editableSource !== undefined
        ? `${editableSource.frames.length} frames from ${editableSource.path}`
        : `from ${args.source}`;
    return {
      exitCode: 0,
      fields: {
        runDir,
        runId: run.runId,
        candidate: candidate.id,
        sha256: candidate.sha256,
        digitalSourceType: candidate.provenance.digitalSourceType,
        ...(editableSource !== undefined && { editableSource }),
        ...(candidate.provenance.sourceFile !== undefined && {
          sourceFile: candidate.provenance.sourceFile,
        }),
      },
      human: [
        `staged ${candidate.id} (${from}) in ${runDir}`,
        `pick it with: assetgrove pick --run ${runDir} --candidate ${candidate.id} --target <dir>`,
      ].join("\n"),
    };
  },
});
