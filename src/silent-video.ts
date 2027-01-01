import { videoTool } from "./animation/video-decode.ts";
import type { ApprovalGate } from "./approvals.ts";
import { runTool } from "./extension/tools.ts";
import type { ImageInput } from "./gateway/provider.ts";
import { ProviderError } from "./errors.ts";

export type VideoDecode = { gate: ApprovalGate; projectDir: string };
export const COPY_VIDEO_ARGS = [
  "-i",
  "file:in",
  "-map",
  "0:v:0",
  "-c:v",
  "copy",
  "-map_metadata",
  "-1",
  "-map_chapters",
  "-1",
  "silent.mkv",
] as const;

/** Matroska accepts both WebM and QuickTime video codecs without re-encoding. */
export async function silentVideo(bytes: Uint8Array, decode?: VideoDecode): Promise<ImageInput> {
  try {
    const { createFile } = await import("mp4box");
    return { mediaType: "video/mp4", bytes: silentMp4(bytes, createFile()) };
  } catch (error) {
    if (!decode) throw error;
  }
  const ran = await runTool(
    videoTool(decode.gate.settings),
    { args: [...COPY_VIDEO_ARGS], files: { in: bytes } },
    decode,
  );
  const output = ran.files.find((file) => file.path === "silent.mkv");
  if (ran.exitCode !== 0 || !output?.content.length)
    throw new ProviderError("No video track could be recovered.");
  return { mediaType: "video/x-matroska", bytes: output.content };
}

/** Remux only video samples so even the resumable call journal contains no soundtrack. */
function silentMp4(
  bytes: Uint8Array,
  file: ReturnType<typeof import("mp4box").createFile>,
): Uint8Array {
  const chunks: Buffer[] = [];
  const invalid = () => new ProviderError("The provider returned an unreadable video track.");
  file.onError = () => {
    throw invalid();
  };
  file.onReady = (info) => {
    const track = info.videoTracks[0];
    if (!track) throw invalid();
    file.setSegmentOptions(track.id, null, { nbSamples: 100 });
    const [init] = file.initializeSegmentation("per-track");
    if (!init) throw invalid();
    chunks.push(Buffer.from(init.buffer));
    file.start();
  };
  file.onSegment = (_id, _user, data) => {
    chunks.push(Buffer.from(data));
  };
  file.appendBuffer(Object.assign(new Uint8Array(bytes).buffer, { fileStart: 0 }));
  file.flush();
  if (chunks.length < 2) throw invalid();
  return Buffer.concat(chunks);
}
