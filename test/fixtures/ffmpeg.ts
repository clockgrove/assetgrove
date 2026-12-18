/**
 * The FFmpeg on PATH, found as core finds it when `audio.ffmpeg` is unset (src/audio/ffmpeg.ts), by
 * its real path; undefined without one, when the FFmpeg tests skip.
 */
import { ffmpegOnPath } from "../../src/audio/ffmpeg.ts";

export const ffmpegExecutable: string | undefined = ffmpegOnPath();
