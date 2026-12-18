/**
 * Decoding a generated video into frames. The decode is the developer's FFmpeg (`audio.ffmpeg`, else `ffmpeg` on PATH:
 * one FFmpeg serves audio and video), run as the core tool `video:ffmpeg` with a fixed argv under
 * approval, as the audio decode is (src/audio/ffmpeg-decode.ts). The video is written into scratch
 * as `in` and named `file:in`, so one approval holds for every video. FFmpeg leaves numbered PNG
 * frames, 512 px tall, in scratch, which core's PNG decoder reads.
 */
import { accessSync, constants, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { projectOf, requireApproval } from "../approvals.ts";
import type { ApprovalGate, CommandIdentity } from "../approvals.ts";
import { searchPath } from "../env.ts";
import { InputError } from "../errors.ts";
import type { RegisteredTool } from "../extensions/registry.ts";
import { runTool, toolExecutable, toolIdentity } from "../extension/tools.ts";
import type { ToolStep } from "../extension/tools.ts";
import { decodeImage } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
import type { Settings } from "../settings.ts";

export const VIDEO_DECODE_TOOL = "video:ffmpeg";

const INPUT = "in";
const FRAME = /^f\d{5}\.png$/;

/** The fixed argv, relative to scratch: the video as `in`, PNG frames 512 px tall left in scratch. */
export const VIDEO_DECODE_ARGS: readonly string[] = [
  ...["-i", `file:${INPUT}`, "-an", "-map_metadata", "-1", "-vf", "scale=-2:512"],
  ...["-fflags", "+bitexact", "-f", "image2", "-start_number", "0", "f%05d.png"],
];

/** The real path of the first executable `ffmpeg` file on `path`, or undefined. */
function ffmpegOnPath(path: string | undefined): string | undefined {
  const name = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  for (const dir of (path ?? "").split(delimiter)) {
    if (dir === "") continue;
    const candidate = join(dir, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      // As the shell does, a file this process cannot execute is passed over.
      if (process.platform !== "win32") accessSync(candidate, constants.X_OK);
      return realpathSync.native(candidate);
    } catch {
      // not here
    }
  }
  return undefined;
}

/**
 * The tool `video:ffmpeg` on the executable `audio.ffmpeg` names, else the `ffmpeg` found on PATH;
 * neither, bad input naming the fix.
 */
export function videoTool(
  settings: Pick<Settings, "audio">,
  path: string | undefined = searchPath(),
): RegisteredTool {
  const set = settings.audio?.ffmpeg;
  const ffmpeg = set ?? ffmpegOnPath(path);
  if (ffmpeg === undefined)
    throw new InputError(
      "a video is decoded by FFmpeg, which Assetgrove does not ship; install FFmpeg (https://ffmpeg.org/download.html) so `ffmpeg` is on PATH, or set audio.ffmpeg (settings_change's ffmpeg) to the absolute path of its executable",
    );
  return {
    id: VIDEO_DECODE_TOOL,
    pack: "video",
    package: "@clockgrove/assetgrove",
    setting: "ffmpeg",
    settings: { ffmpeg },
    where:
      set === undefined
        ? "ffmpeg on PATH (audio.ffmpeg unset)"
        : "audio.ffmpeg in the developer settings",
  };
}

/**
 * The identity of the decode run with `executable` and the fixed `args` (the clip decode's by
 * default), which a developer approves.
 */
export function videoDecodeToolIdentity(
  executable: string,
  projectDir: string,
  args: readonly string[] = VIDEO_DECODE_ARGS,
): CommandIdentity {
  const scratch = mkdtempSync(join(tmpdir(), "assetgrove-video-identity-"));
  try {
    return toolIdentity({
      tool: VIDEO_DECODE_TOOL,
      executable: toolExecutable(videoTool({ audio: { ffmpeg: executable } })),
      args,
      scratch,
      projectDir: projectOf(projectDir),
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Refuses, without running FFmpeg, unless the decode run is approved: before a video is paid for. */
export async function requireVideoDecodeApproval(
  gate: ApprovalGate,
  projectDir: string,
  args: readonly string[] = VIDEO_DECODE_ARGS,
): Promise<void> {
  const executable = toolExecutable(videoTool(gate.settings));
  await requireApproval(videoDecodeToolIdentity(executable, projectDir, args), gate);
}

/** Decodes a video through the approved FFmpeg run; the version and frame rate are read from stderr. */
export async function decodeVideo(
  bytes: Uint8Array,
  name: string,
  run: { gate: ApprovalGate; projectDir: string },
): Promise<{
  frames: Raster[];
  fps?: number;
  decodedBy: { name: "ffmpeg"; version: string };
  tool: ToolStep;
}> {
  const ran = await runTool(
    videoTool(run.gate.settings),
    { args: [...VIDEO_DECODE_ARGS], files: { [INPUT]: bytes } },
    { gate: run.gate, projectDir: run.projectDir },
  );
  const tail = ran.stderr.trim().split("\n").slice(-3).join(" | ");
  // Zero-padded names: their order is the frames' order.
  const files = ran.files
    .filter((file) => FRAME.test(file.path))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  if (ran.exitCode !== 0)
    throw new InputError(`FFmpeg could not decode ${name} (exit ${ran.exitCode}): ${tail}`);
  if (files.length === 0) throw new InputError(`FFmpeg decoded no frames from ${name}: ${tail}`);
  const fps = /, (\d+(?:\.\d+)?) fps/.exec(ran.stderr)?.[1];
  return {
    frames: files.map((file) => decodeImage(file.content)),
    ...(fps !== undefined && { fps: Number(fps) }),
    decodedBy: {
      name: "ffmpeg",
      version: /^ffmpeg version (\S+)/m.exec(ran.stderr)?.[1] ?? "unknown",
    },
    tool: ran.step,
  };
}
