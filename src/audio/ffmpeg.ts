/**
 * The developer's FFmpeg, found by one rule for every run of it (the AAC encode, the audio decode
 * and the video decode): `audio.ffmpeg` when set, else the `ffmpeg` on PATH, found by
 * `resolveProgram` (PATHEXT on Windows). Assetgrove ships no FFmpeg; with neither, the run is bad
 * input naming both ways to give it.
 */
import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { resolveProgram } from "../approvals.ts";
import type { Env } from "../env.ts";
import { InputError } from "../errors.ts";
import type { RegisteredTool } from "../extensions/registry.ts";
import type { Settings } from "../settings.ts";

/** The real path of the `ffmpeg` on PATH this process may run, or undefined. */
export function ffmpegOnPath(env?: Env): string | undefined {
  const found = resolveProgram("ffmpeg", process.cwd(), {
    search: true,
    ...(env !== undefined && { env }),
  });
  return isAbsolute(found) ? realpathSync.native(found) : undefined;
}

/**
 * The core tool `id` (of `pack`) on the developer's FFmpeg; with none set or on PATH, bad input
 * starting with `needs` (what runs FFmpeg).
 */
export function ffmpegTool(
  tool: { id: string; pack: string; needs: string },
  settings: Pick<Settings, "audio">,
  env?: Env,
): RegisteredTool {
  const set = settings.audio?.ffmpeg;
  const ffmpeg = set ?? ffmpegOnPath(env);
  if (ffmpeg === undefined)
    throw new InputError(
      `${tool.needs} FFmpeg, which Assetgrove does not ship; install FFmpeg (https://ffmpeg.org/download.html) so ffmpeg is on PATH, or set audio.ffmpeg (settings_change's ffmpeg) to the absolute path of its executable`,
    );
  return {
    id: tool.id,
    pack: tool.pack,
    package: "@clockgrove/assetgrove",
    setting: "ffmpeg",
    settings: { ffmpeg },
    where:
      set === undefined
        ? "ffmpeg on PATH (audio.ffmpeg unset)"
        : "audio.ffmpeg in the developer settings",
  };
}
