/**
 * Decoding a compressed sound the developer already has (an Ogg or an `.m4a`) for `stage-source`.
 * The Vorbis decoders on npm depend on LGPL `codec-parser` and the AAC decoders are GPL
 * (docs/decisions.md), so the decode is the developer's FFmpeg (`audio.ffmpeg`), run as the core
 * tool `audio:ffmpeg` with a fixed argv under approval, as an AAC rendition's encode is
 * (src/audio/aac.ts). The file is written into scratch as `in` and named as `file:in`: a seekable
 * input, since an M4A's `moov` box often comes after its audio and cannot be read from a pipe, and
 * not a path the identity hashes, so one approval holds for every sound, as standard input did.
 * FFmpeg leaves a 32-bit float WAV in scratch, which core's WAV decoder reads.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectOf } from "../approvals.ts";
import type { ApprovalGate, CommandIdentity } from "../approvals.ts";
import { InputError } from "../errors.ts";
import type { RegisteredTool } from "../extensions/registry.ts";
import { runTool, toolExecutable, toolIdentity } from "../extension/tools.ts";
import type { ToolStep } from "../extension/tools.ts";
import type { Settings } from "../settings.ts";
import { AAC_TOOL } from "./aac.ts";
import { decodeAudio } from "./engine.ts";
import type { AudioItem } from "./engine.ts";

const INPUT = "in";
const OUTPUT = "out.wav";

/** The fixed argv, relative to scratch: the file as `in`, a float WAV left in scratch. */
export const DECODE_ARGS: readonly string[] = [
  ...["-i", `file:${INPUT}`, "-vn", "-map_metadata", "-1"],
  ...["-fflags", "+bitexact", "-flags:a", "+bitexact", "-c:a", "pcm_f32le", "-f", "wav", OUTPUT],
];

function decodeTool(settings: Pick<Settings, "audio">): RegisteredTool {
  const ffmpeg = settings.audio?.ffmpeg;
  if (ffmpeg === undefined)
    throw new InputError(
      "an Ogg or M4A sound is decoded by FFmpeg; set audio.ffmpeg in the developer settings to the absolute path of the FFmpeg executable, or give a WAV",
    );
  return {
    id: AAC_TOOL,
    pack: "audio",
    package: "@clockgrove/assetgrove",
    setting: "ffmpeg",
    settings: { ffmpeg },
    where: "audio.ffmpeg in the developer settings",
  };
}

/** The identity of the decode run with `executable`, which a developer approves (docs/audio.md). */
export function decodeToolIdentity(executable: string, projectDir: string): CommandIdentity {
  const scratch = mkdtempSync(join(tmpdir(), "assetgrove-decode-identity-"));
  try {
    return toolIdentity({
      tool: AAC_TOOL,
      executable: toolExecutable(decodeTool({ audio: { ffmpeg: executable } })),
      args: DECODE_ARGS,
      scratch,
      projectDir: projectOf(projectDir),
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Decodes an Ogg or `.m4a` through the approved FFmpeg run; the version is read from its banner. */
export async function decodeWithFfmpeg(
  bytes: Uint8Array,
  name: string,
  run: { gate: ApprovalGate; projectDir: string },
): Promise<{ item: AudioItem; decodedBy: { name: string; version: string }; tool: ToolStep }> {
  const ran = await runTool(
    decodeTool(run.gate.settings),
    { args: [...DECODE_ARGS], files: { [INPUT]: bytes } },
    { gate: run.gate, projectDir: run.projectDir },
  );
  const out = ran.files.find((file) => file.path === OUTPUT);
  const tail = ran.stderr.trim().split("\n").slice(-3).join(" | ");
  if (ran.exitCode !== 0 || out === undefined)
    throw new InputError(`FFmpeg could not decode ${name} (exit ${ran.exitCode}): ${tail}`);
  const item = decodeAudio(out.content, name);
  // FFmpeg exits 0 on a file it reads only part of, leaving a WAV of no samples.
  if ((item.channels[0]?.length ?? 0) === 0)
    throw new InputError(`FFmpeg decoded no audio from ${name}: ${tail}`);
  const version = /^ffmpeg version (\S+)/m.exec(ran.stderr)?.[1] ?? "unknown";
  return {
    item,
    decodedBy: { name: "ffmpeg", version },
    tool: ran.step,
  };
}
