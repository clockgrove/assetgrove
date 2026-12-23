import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import encodeMp3 from "@audio/encode-mp3";
import { InputError } from "../errors.ts";
import type { Media, SceneFormat } from "../make.ts";
import { DIGITAL_SOURCE_TYPES, markMedia } from "../metadata.ts";
import { type AudioItem, decodeAudio, encodeWav, frameCount } from "./engine.ts";
import { audioFrameOffset, decodeMp3, mp3Signature } from "./mp3.ts";
import { encodeOgg, OGG_QUALITY } from "./ogg.ts";
import { encodeOpus } from "./opus.ts";
import { oggCodec } from "./vorbis-comments.ts";

export interface SceneAac {
  encode(item: AudioItem): Promise<Uint8Array>;
  decode(bytes: Uint8Array, name: string, format: "aac" | "mov"): Promise<AudioItem>;
}

export class NeedsFfmpeg extends InputError {
  readonly requires = "ffmpeg";
  constructor(cause?: unknown) {
    super("AAC requires FFmpeg", { cause });
  }
}

export async function decodePart(
  bytes: Uint8Array,
  name: string,
  aac?: SceneAac,
): Promise<AudioItem> {
  const mp4 = Buffer.from(bytes.subarray(4, 8)).toString() === "ftyp";
  const at = audioFrameOffset(bytes);
  // ADTS shares the MPEG sync word but has zero layer bits.
  if (mp4 || (bytes[at] === 0xff && (bytes[at + 1]! & 0xf6) === 0xf0)) {
    if (!aac) throw new NeedsFfmpeg();
    return aac.decode(bytes, name, mp4 ? "mov" : "aac");
  }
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
  aac?: SceneAac,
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
      if (!aac) throw new NeedsFfmpeg();
      return marked(await aac.encode(item), "audio/mp4");
  }
}

// The library never searches PATH or uses the CLI's temporary tool directory.
// Fragmented MP4 lets the muxer finish on a non-seekable pipe.
export function pipedAac(executable: string, signal: AbortSignal): SceneAac {
  function pipe(bytes: Uint8Array, format: string, args: string[]): Promise<Uint8Array> {
    if (!isAbsolute(executable)) throw new NeedsFfmpeg();
    return new Promise((resolve, reject) => {
      const child = spawn(
        executable,
        [
          ...[
            "-nostdin",
            "-v",
            "error",
            "-protocol_whitelist",
            "pipe",
            "-f",
            format,
            "-i",
            "pipe:0",
          ],
          ...["-vn", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact"],
          ...args,
          "pipe:1",
        ],
        { signal, env: {}, stdio: ["pipe", "pipe", "ignore"] },
      );
      const chunks: Buffer[] = [];
      child.stdout.on("data", (data: Buffer) => chunks.push(data));
      child.once("error", (cause) =>
        reject(signal.aborted ? signal.reason : new NeedsFfmpeg(cause)),
      );
      child.stdin.on("error", () => child.kill());
      child.once("close", (code) => {
        if (code === 0 && chunks.length) resolve(Buffer.concat(chunks));
        else reject(new InputError("FFmpeg failed to process AAC"));
      });
      child.stdin.end(bytes);
    });
  }

  return {
    encode: (item) =>
      pipe(encodeWav(item), "wav", [
        "-ar",
        "48000",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "frag_keyframe+empty_moov",
        "-f",
        "mp4",
      ]),
    async decode(bytes, name, format) {
      const wav = await pipe(bytes, format, ["-c:a", "pcm_f32le", "-f", "wav"]);
      return decodeAudio(wav, name);
    },
  };
}
