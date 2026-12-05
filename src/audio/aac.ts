/**
 * AAC-LC renditions in an MP4 audio container, `.m4a` (docs/audio.md, "AAC through FFmpeg"). No
 * WebAssembly or JavaScript AAC encoder has a licence this repository can take (docs/decisions.md), so the
 * encode is a pinned FFmpeg run in scratch under the developer's approval, the mechanism packs use
 * for Godot (src/extension/tools.ts). The master goes in on standard input and the argv names no
 * per-asset file, so one approval holds for every asset. AAC runs at 48 kHz; a master at another
 * rate is resampled first with the `resample` operation's converter. The padding is read back from
 * the `.m4a`'s edit list with mp4box (BSD-3-Clause), never trusted from the encoder.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFile } from "mp4box";
import { projectOf } from "../approvals.ts";
import type { ApprovalGate, CommandIdentity } from "../approvals.ts";
import { InputError } from "../errors.ts";
import type { RegisteredTool } from "../extensions/registry.ts";
import { runTool, toolExecutable, toolIdentity } from "../extension/tools.ts";
import type { ToolStep } from "../extension/tools.ts";
import type { Settings } from "../settings.ts";
import type { AudioItem } from "./engine.ts";
import { encodeWav, frameCount } from "./engine.ts";
import { resampleChannels } from "./operations.ts";

/** AAC renditions are 48 kHz. */
export const AAC_RATE = 48000;
export const AAC_MEDIA_TYPE = "audio/mp4";
export const AAC_TOOL = "audio:ffmpeg";
/** The encoder's defaults: bitrate in kbps. */
export const AAC_DEFAULTS = { bitrate: 128 } as const;
/** An AAC-LC frame is 1024 samples per channel. */
const AAC_FRAME = 1024;
const OUTPUT = "out.m4a";

/** The fixed argv, relative to scratch: the WAV on standard input, the `.m4a` left in scratch. */
export const AAC_ARGS: readonly string[] = [
  ...["-f", "wav", "-i", "pipe:0"],
  ...["-c:a", "aac", "-profile:a", "aac_low", "-b:a", `${AAC_DEFAULTS.bitrate}k`],
  ...["-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact"],
  ...["-movie_timescale", String(AAC_RATE), "-f", "mp4", OUTPUT],
];

/** The tool the developer settings' `audio.ffmpeg` names. */
export function aacTool(settings: Pick<Settings, "audio">): RegisteredTool {
  const ffmpeg = settings.audio?.ffmpeg;
  if (ffmpeg === undefined)
    throw new InputError(
      "the target profile's audio.delivery lists aac, which runs FFmpeg; set audio.ffmpeg in the developer settings to the absolute path of the FFmpeg executable",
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

/** The identity of the AAC run with `executable`, which a developer approves (docs/audio.md). */
export function aacToolIdentity(executable: string, projectDir: string): CommandIdentity {
  const scratch = mkdtempSync(join(tmpdir(), "assetgrove-aac-identity-"));
  try {
    return toolIdentity({
      tool: AAC_TOOL,
      executable: toolExecutable(aacTool({ audio: { ffmpeg: executable } })),
      args: AAC_ARGS,
      scratch,
      projectDir: projectOf(projectDir),
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The encoder as recorded on each `.m4a`: FFmpeg's version and licence, and the executable's hash. */
export interface AacEncoder {
  name: "ffmpeg aac";
  version: string;
  vendor: "FFmpeg";
  license: string;
  sha256: string;
}

export interface AacRendition {
  bytes: Uint8Array;
  sampleRate: 48000;
  channels: number;
  /** The 48 kHz frames fed to the encoder. */
  frames: number;
  paddingStartFrames: number;
  paddingEndFrames: number;
  encoder: AacEncoder;
  tool: ToolStep;
}

function ffmpegEncoder(banner: string, executable: string, files: Record<string, string>) {
  const version = /^ffmpeg version (\S+)/m.exec(banner)?.[1];
  const sha256 = files[executable.split("\\").join("/")];
  if (version === undefined || sha256 === undefined)
    throw new InputError(
      `the audio.ffmpeg executable ${executable} did not print an FFmpeg banner`,
    );
  const gpl = /^\s*configuration:.*--enable-gpl/m.test(banner);
  return {
    name: "ffmpeg aac",
    version,
    vendor: "FFmpeg",
    license: gpl ? "GPL-2.0-or-later" : "LGPL-2.1-or-later",
    sha256,
  } satisfies AacEncoder;
}

/**
 * Encodes a master as AAC-LC in `.m4a` at 48 kHz through the approved FFmpeg run. The master goes
 * in as a float or 24-bit WAV so the converter adds no quantisation.
 */
export async function encodeAac(
  master: AudioItem,
  run: { gate: ApprovalGate; projectDir: string },
): Promise<AacRendition> {
  if (master.channels.length < 1 || master.channels.length > 2)
    throw new InputError(
      `encode: AAC renditions are mono or stereo; this sound has ${master.channels.length} channels (fold it with the mono step)`,
    );
  if (frameCount(master) === 0) throw new InputError("encode: the sound has no samples");
  const tool = aacTool(run.gate.settings);
  const executable = toolExecutable(tool);
  const planes =
    master.sampleRate === AAC_RATE
      ? master.channels
      : await resampleChannels(master.channels, master.sampleRate, AAC_RATE);
  const bitDepth = master.bitDepth === "24" || master.bitDepth.startsWith("32") ? "32f" : "24";
  const wav = encodeWav({ ...master, channels: planes, sampleRate: AAC_RATE, bitDepth });
  const ran = await runTool(
    tool,
    { args: [...AAC_ARGS], stdin: wav },
    { gate: run.gate, projectDir: run.projectDir },
  );
  const out = ran.files.find((file) => file.path === OUTPUT);
  if (ran.exitCode !== 0 || out === undefined)
    throw new InputError(
      `encode: FFmpeg did not write the AAC (exit ${ran.exitCode}): ${ran.stderr.trim().split("\n").slice(-5).join(" | ")}`,
    );
  const identity = aacToolIdentity(executable, run.projectDir);
  return {
    bytes: out.content,
    sampleRate: AAC_RATE,
    channels: planes.length,
    frames: planes[0]!.length,
    ...paddingOf(out.content, planes[0]!.length),
    encoder: ffmpegEncoder(ran.stderr, executable, identity.files),
    tool: ran.step,
  };
}

function paddingOf(bytes: Uint8Array, frames: number) {
  const read = readAacPadding(bytes);
  if (Math.abs(read.frames - frames) > 1)
    throw new InputError(
      `encode: the AAC holds ${read.frames} frames after its padding; ${frames} were encoded`,
    );
  return { paddingStartFrames: read.paddingStartFrames, paddingEndFrames: read.paddingEndFrames };
}

/** What the `.m4a` records of its own padding. */
export interface AacPadding {
  sampleRate: number;
  channels: number;
  /** `mp4a.40.2`, AAC-LC. */
  codec: string;
  /** The priming a decoder drops from the start: the edit list's `media_time`. */
  paddingStartFrames: number;
  /** The frames after the audio, to the end of the last AAC frame. */
  paddingEndFrames: number;
  /** The audio frames between the paddings, at the track's rate. */
  frames: number;
}

/** Reads the padding from an `.m4a`'s edit list; refuses a file without one, with other tracks or codecs. */
export function readAacPadding(bytes: Uint8Array): AacPadding {
  const buffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer & { fileStart: number };
  buffer.fileStart = 0;
  const file = createFile();
  let failure: unknown;
  file.onError = (error) => (failure = error);
  file.appendBuffer(buffer);
  file.flush();
  const moov = file.moov;
  if (failure !== undefined || moov === undefined)
    throw new InputError(
      `the file is not an MP4 with a movie box${failure ? `: ${String(failure)}` : ""}`,
    );
  if (moov.traks.length !== 1)
    throw new InputError(`the .m4a has ${moov.traks.length} tracks; an audio rendition has one`);
  const trak = moov.traks[0]!;
  const entry = trak.mdia.minf.stbl.stsd.entries[0] as unknown as {
    channel_count?: number;
    samplerate?: number;
    getCodec?: () => string;
  };
  const codec = entry.getCodec?.();
  if (codec !== "mp4a.40.2")
    throw new InputError(
      `the .m4a's codec is ${codec ?? "not audio"}; only AAC-LC (mp4a.40.2) is read`,
    );
  const edit = trak.edts?.elst?.entries[0];
  if (edit === undefined)
    throw new InputError("the .m4a has no edit list, so its padding is not recorded");
  const mediaScale = trak.mdia.mdhd.timescale;
  const frames = Math.round((edit.segment_duration * mediaScale) / moov.mvhd.timescale);
  const total = trak.mdia.minf.stbl.stsz.sample_count * AAC_FRAME;
  const paddingEndFrames = total - edit.media_time - frames;
  if (edit.media_time < 0 || paddingEndFrames < 0)
    throw new InputError(
      `the .m4a's edit list does not fit its ${total} decoded frames (starts at ${edit.media_time}, lasts ${frames})`,
    );
  return {
    sampleRate: entry.samplerate ?? mediaScale,
    channels: entry.channel_count ?? 0,
    codec,
    paddingStartFrames: edit.media_time,
    paddingEndFrames,
    frames,
  };
}
