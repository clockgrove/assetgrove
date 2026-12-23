import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import encodeMp3 from "@audio/encode-mp3";
import { InputError } from "../errors.ts";
import type { Media, SceneFormat } from "../make.ts";
import { DIGITAL_SOURCE_TYPES, markMedia } from "../metadata.ts";
import { type AudioItem, decodeAudio, encodeWav, frameCount } from "./engine.ts";
import { decodeMp3, mp3Signature } from "./mp3.ts";
import { encodeOgg, OGG_QUALITY } from "./ogg.ts";
import { encodeOpus } from "./opus.ts";
import { oggCodec } from "./vorbis-comments.ts";

export async function decodePart(bytes: Uint8Array, name: string): Promise<AudioItem> {
  if (mp3Signature(bytes)) return decodeMp3(bytes, name);
  if (Buffer.from(bytes.subarray(0, 4)).toString() !== "OggS") return decodeAudio(bytes, name);
  const decoder =
    oggCodec(bytes) === "opus"
      ? await import("@audio/decode-opus")
      : await import("@audio/decode-vorbis");
  try {
    const { sampleRate, channelData } = await decoder.default(bytes);
    return {
      name,
      sampleRate,
      bitDepth: "32f",
      meta: {},
      channels: channelData.map((c) => Float64Array.from(c)),
    };
  } catch (cause) {
    throw new InputError("invalid Ogg audio " + name, { cause });
  }
}

const source = DIGITAL_SOURCE_TYPES.composite;
async function mp3(item: AudioItem) {
  const encoder = await encodeMp3({
    sampleRate: item.sampleRate,
    channels: 2,
    stream: true,
    frames: frameCount(item),
    meta: { comment: "DigitalSourceType=" + source },
  });
  try {
    const bytes = Buffer.concat([
      encoder.encode(item.channels.map((c) => Float32Array.from(c))),
      encoder.flush(),
    ]);
    const header = encoder.head?.();
    if (header) bytes.set(header);
    return bytes;
  } finally {
    encoder.free();
  }
}

export async function encodeScene(
  item: AudioItem,
  wav: Uint8Array,
  format: SceneFormat,
  aac?: (item: AudioItem) => Promise<Uint8Array>,
): Promise<Media> {
  const marked = (bytes: Uint8Array, mediaType: string) => ({
    mediaType,
    bytes: markMedia(bytes, mediaType, source),
  });
  switch (format) {
    case "wav":
      return marked(wav, "audio/wav");
    case "mp3":
      return { bytes: await mp3(item), mediaType: "audio/mpeg" };
    case "vorbis":
      return marked(await encodeOgg(item, OGG_QUALITY.default, 1), "audio/ogg");
    case "opus":
      return marked((await encodeOpus(item, { serial: 1 })).bytes, "audio/ogg");
    case "aac":
      if (!aac) throw new InputError("AAC requires FFmpeg");
      return marked(await aac(item), "audio/mp4");
  }
}

// The library never searches PATH or uses the CLI's temporary tool directory.
// Fragmented MP4 lets the muxer finish on a non-seekable pipe.
export async function pipedAac(
  item: AudioItem,
  executable: string,
  signal: AbortSignal,
): Promise<Uint8Array> {
  if (!isAbsolute(executable)) throw new InputError("AAC requires an absolute FFmpeg path");
  const wav = encodeWav(item);
  return new Promise((resolve, reject) => {
    const child = spawn(
      executable,
      [
        "-nostdin",
        "-v",
        "error",
        "-f",
        "wav",
        "-i",
        "pipe:0",
        "-map_metadata",
        "-1",
        "-ar",
        "48000",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-fflags",
        "+bitexact",
        "-flags:a",
        "+bitexact",
        "-movflags",
        "frag_keyframe+empty_moov",
        "-f",
        "mp4",
        "pipe:1",
      ],
      { signal, env: {}, stdio: ["pipe", "pipe", "ignore"] },
    );
    const chunks: Buffer[] = [];
    child.stdout.on("data", (data: Buffer) => chunks.push(data));
    child.once("error", (cause) =>
      reject(signal.aborted ? signal.reason : new InputError("AAC requires FFmpeg", { cause })),
    );
    child.stdin.on("error", () => child.kill());
    child.once("close", (code) => {
      if (code === 0 && chunks.length) resolve(Buffer.concat(chunks));
      else reject(new InputError("FFmpeg failed to encode AAC"));
    });
    child.stdin.end(wav);
  });
}
