/**
 * A sound the developer already has (WAV, Ogg or M4A), taken for an audio kind (`sfx`, `ambience`,
 * `music`): decoded by its own bytes (a WAV by core's decoder, an Ogg or M4A by the approved FFmpeg,
 * src/audio/ffmpeg-decode.ts), made the kind's master by its default recipe as a generated sound is
 * (src/audio/kinds.ts), and judged by the kind's exact checks. A sound that fails one is refused;
 * nothing is judged by a model. Provenance names the file by its name and hash.
 */
import { basename } from "node:path";
import type { ApprovalGate } from "../approvals.ts";
import { RefusingCaller } from "../calls.ts";
import { InputError } from "../errors.ts";
import { runKindChecks } from "../generators/generator.ts";
import { validateKindSpec } from "../kind-schemas.ts";
import { mediaCheckContext } from "../media.ts";
import { embedDigitalSourceType, metadataStep } from "../metadata.ts";
import { sha256 } from "../request.ts";
import { AUDIO_CHECKS } from "../audio/checks.ts";
import { decodeAudio } from "../audio/engine.ts";
import { decodeWithFfmpeg } from "../audio/ffmpeg-decode.ts";
import { audioGenerators, masterOf } from "../audio/kinds.ts";
import type { StyleBible } from "../types.ts";
import type { SourceInput, StagedMedia } from "./stage.ts";

import type { prepareGroup } from "./group.ts";
import { callsSha256 } from "../provenance-binding.ts";

/** Checks read no style bible here, as `import --spec`'s do not. */
const NO_BIBLE: StyleBible = { version: "none", palette: [], references: [] };

/** The sound's type from its own signature: RIFF/WAVE, an Ogg page, or an MP4 `ftyp` box. */
export function soundType(bytes: Uint8Array): "audio/wav" | "audio/ogg" | "audio/mp4" | undefined {
  const head = Buffer.from(bytes.subarray(0, 12)).toString("latin1");
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WAVE") return "audio/wav";
  if (head.startsWith("OggS")) return "audio/ogg";
  if (head.slice(4, 8) === "ftyp") return "audio/mp4";
  return undefined;
}

/** A kind of `audioGenerators` takes the file; any other kind is not a sound's. */
export function isSoundKind(kind: unknown): boolean {
  return audioGenerators.some((g) => g.kind === kind);
}

export async function stageSound(
  input: SourceInput,
  run: { gate: ApprovalGate; projectDir: string } | undefined,
  group?: Awaited<ReturnType<typeof prepareGroup>>,
): Promise<StagedMedia> {
  const { bytes, spec, profile } = input;
  const generator = audioGenerators.find((g) => g.kind === spec.kind)!;
  validateKindSpec(generator, spec);
  const name = basename(input.path);
  const mediaType = soundType(bytes);
  if (mediaType === undefined)
    throw new InputError(`${name} is not a sound Assetgrove reads (WAV, Ogg or M4A)`);
  let decoded;
  if (group) decoded = { item: group.item };
  else if (mediaType === "audio/wav") decoded = { item: decodeAudio(bytes, name) };
  else if (run === undefined)
    throw new InputError(`${name} is decoded by FFmpeg, which needs the approval gate`);
  else decoded = await decodeWithFfmpeg(bytes, name, run);

  const { output, parameters } = await masterOf(spec, profile, decoded.item);
  const refusing = () =>
    new RefusingCaller(`an exact check of ${spec.kind} makes no provider call`);
  const checks = await runKindChecks(
    AUDIO_CHECKS,
    { spec, profile, bible: NO_BIBLE, output, ...mediaCheckContext("audio", output) },
    refusing(),
    refusing,
  );
  const failed = checks.filter((r) => !r.passed);
  if (failed.length > 0)
    throw new InputError(
      `${name} fails the ${spec.kind} checks: ${failed.map((r) => `${r.check}: ${r.reason}`).join("; ")}`,
    );
  return {
    bytes: embedDigitalSourceType(
      output.bytes,
      "audio/wav",
      input.digitalSourceType,
      group ? { models: group.models, callsSha256: callsSha256(group) } : {},
    ),
    mediaType: "audio/wav",
    extension: "wav",
    reasons: [
      {
        check: "source-audio",
        passed: true,
        reason: group
          ? `mixed ${group.voices.length} voices from ${group.takes.length} picked masters`
          : `the sound is read from ${name} as recorded (${mediaType}) and made the ${spec.kind} master by its default recipe`,
        source: "deterministic",
      },
      ...checks,
    ],
    fields: { ...output.fields, ...(group && { takes: group.takes }) },
    provenance: {
      generator: "file",
      route: "source:file",
      prompt: group
        ? "Local voice group from picked masters."
        : `Taken from ${name} as recorded; no model call.`,
      parameters: {
        ...parameters,
        ...(group && {
          takes: group.takes,
          voices: group.voices,
          seed: group.seed,
          ...(group.events
            ? { events: group.events, pitchEngine: "linear interpolation" }
            : { pitchEngine: "@soundtouchjs/core 2.1.1" }),
        }),
        ...("decodedBy" in decoded && { decodedBy: decoded.decodedBy, tool: decoded.tool }),
      },
      sourceFile: {
        name,
        sha256: sha256(bytes),
        mediaType,
        ...(input.local && { use: "local" as const }),
      },
      steps: [metadataStep(input.digitalSourceType, [])],
    },
  };
}
