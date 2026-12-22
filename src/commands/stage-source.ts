import { archiveStagedRun } from "../runs/execute.ts";
import { previewFields, runPreviews } from "../previews.ts";
import { GLB_MEDIA_TYPE } from "../model3d/glb.ts";
import { stageSingle, stageBatch, type StageSourceArgs } from "../source/batch.ts";
import { defineCommand } from "./types.ts";

export const stageSourceCommand = defineCommand<StageSourceArgs>({
  name: "stage-source",
  tool: "stage_source",
  summary:
    "stage existing files (strips, still images, sounds or 3D models) as candidates, with no model call",
  details: `Stages a file the developer already has as one candidate, c1, in a run directory a \`pick\`
can take. Calls no model, needs no key and spends nothing. The spec's kind decides what the file is:

- A strip kind (such as sprite-strip): a finished PNG or WebP strip or grid. Give frames.width,
  frames.height and frames.count. Cells are copied left to right, top to bottom with no resizing
  or repositioning. To choose cells, give frames.cells as count zero-based indices in order.
- A strip kind also takes an Aseprite file. Its layers are composited (normal blend)
  and the frames of the tag named the spec's animationFamily (every frame when the file has no
  tags) are staged as a strip. The provenance records the source file's path and sha256, the tag
  and the frames read, so a pick keeps the lineage.
- A single-frame kind (such as still): a PNG, JPEG, WebP, HEIC or HEIF, read by its bytes, as
  displayed (its rotation applied). Decoded pixels are staged as PNG without resizing, background
  removal or a model check. For a 16-bit PNG, animated PNG or WebP, or non-sRGB image, export a
  single frame as an 8-bit sRGB PNG first. The provenance records the file's name, sha256 and media type as sourceFile. A
  region suffix (file#xywh=x,y,w,h) stages only that box; a mask suffix (file#mask=m.png, or
  file#xywh=x,y,w,h&mask=m.png) makes every pixel the mask excludes transparent. sourceFile then
  records the region and the mask's path and sha256.
- A 3D kind (character-3d or prop-3d): a self-contained .glb. Free checks measure the model
  against the spec and profile. Review the turntable previews and measured fields before picking.
  The original bytes are staged unchanged, including any node animation on a prop.
- An audio kind (sfx, ambience or music): a WAV, Ogg or M4A, read by its bytes. It is made the
  kind's master by the kind's default recipe (resample, mono, trim, fade, loop, gain), as a
  generated sound is, and must pass the kind's exact checks (loudness, true peak, loop points where
  the spec declares a loop); a sound that fails one exits 2. An Ogg or M4A is decoded by the FFmpeg
  named in the developer settings' audio.ffmpeg (else ffmpeg on PATH), a run the developer approves once. The provenance
  records the file as sourceFile.

A still's or Aseprite file's canvas must be the spec's frames width and height when it states them, else the
profile's frame size; a strip's frame count and durationMs are the spec's too when it states them.
An Aseprite strip keeps its tag direction and, unless overridden, each frame's duration.
Declare the source type with --digital-source-type
(for example algorithmicMedia for a script-made image, digitalCreation for a hand-drawn one): an
.aseprite file embeds none, and a still, sound or model keeps the one it embeds. Without either, staging exits 2.
--origin records who made it, as import takes it: human-made with its evidence, or third-party
with its source and licence. Staging exits 2 if the origin is unknown. A digitalCreation
declaration or a generated or composite AI source type establishes origin on its own.
For algorithmicMedia, supply --origin. Staging an edited file makes a new run.

With --batch <file.json> (entries in stage_source), give a non-empty list of {source, spec}
with optional origin and digitalSourceType. A spec or origin can be inline or a file path.
Give each entry a profile and target. Command options supply shared defaults for profile,
target, origin and digitalSourceType. Pass the returned entries directly to pick --batch.
All entries are checked before staging. Repeating a batch reuses intact runs.`,
  input: {
    type: "object",
    properties: {
      source: {
        type: "string",
        description:
          "the file: a PNG or WebP grid, an .aseprite source, a PNG, JPEG, WebP, HEIC or HEIF still, a WAV, Ogg or M4A sound, or a .glb model; a still's <file>#xywh=<x>,<y>,<w>,<h> or <file>#xywh=percent:<x>,<y>,<w>,<h> stages only that region; #mask=<mask.png>, or &mask=<mask.png> after the box, stages the pixels the mask includes and makes the rest transparent",
        placeholder: "<file>",
      },
      spec: {
        type: "string",
        description:
          "the spec: a strip kind for PNG or WebP grids or Aseprite, a single-frame kind for a still, an audio kind for a sound, character-3d or prop-3d for a .glb",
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
      batch: {
        type: "string",
        description: "JSON list of files to stage together",
        placeholder: "<file.json>",
        cliOnly: true,
      },
      entries: {
        type: "array",
        // stageBatch validates each item so one malformed entry cannot hide later errors.
        description:
          "Nonempty list of {source: file path, spec: object or path}. Each entry needs profile and target paths, shared or per entry. Entries can override digitalSourceType and origin (object or path). Supply origin if the source type and declaration leave it unknown.",
        toolOnly: true,
      },
      target: {
        type: "string",
        description: "shared pick target for the batch",
        placeholder: "<dir>",
      },
    },
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "runs" },
  async run(args, ctx) {
    if (args.batch !== undefined || args.entries !== undefined) return stageBatch(args, ctx);
    const { run, runDir, candidate, editableSource } = await stageSingle(args, ctx);
    const from =
      editableSource !== undefined
        ? `${editableSource.frames.length} frames from ${editableSource.path}`
        : `from ${args.source}`;
    const model = candidate.mediaType === GLB_MEDIA_TYPE;
    const previews = previewFields(await runPreviews(runDir));
    return {
      exitCode: 0,
      fields: {
        runDir,
        runId: run.runId,
        ...(await archiveStagedRun(ctx, runDir)),
        ...previews,
        ...(model && { fields: candidate.fields, artifacts: candidate.artifacts }),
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
        ...(model
          ? [
              `measurements (bounds in metres): ${JSON.stringify(candidate.fields)}`,
              ...(previews.previews ?? []).map((view) => `${view.caption}: ${view.path}`),
            ]
          : []),
        `pick it with: assetgrove pick --run ${runDir} --candidate ${candidate.id} --target <dir>`,
      ].join("\n"),
    };
  },
});
