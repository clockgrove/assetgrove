/**
 * A provider's MP3 (Lyria 4 through OpenRouter), decoded for a kind's recipe. The decoder is
 * `mpg123-decoder`, mpg123 compiled to WebAssembly (docs/decisions/audio.md#lyrias-mp3-decoded-by-mpg123-decoder-its-stream-read-by-eventsource-parser), imported on first use so a
 * process that decodes no MP3 never loads it. The MP3 itself is kept as received; only its samples
 * reach the recipe.
 */
import { InputError } from "../errors.ts";
import type { AudioItem } from "./engine.ts";

/** Whether `bytes` start as an MP3 does: an ID3v2 tag, or an MPEG audio frame sync. */
export function mp3Signature(bytes: Uint8Array): boolean {
  if (bytes.length < 3) return false;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  return bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0;
}

export function audioFrameOffset(bytes: Uint8Array): number {
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33 && bytes.length >= 10) {
    const size = (bytes[6]! << 21) | (bytes[7]! << 14) | (bytes[8]! << 7) | bytes[9]!;
    return 10 + size + ((bytes[5]! & 0x10) !== 0 ? 10 : 0);
  }
  return 0;
}

/** Bit rates in kbit/s by index 1 to 14: MPEG-1 layers I, II, III, then MPEG-2/2.5 I, then II and III. */
const KBPS = [
  [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
] as const;
/** Sample rates by index 0 to 2: MPEG-1, MPEG-2, MPEG-2.5. */
const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

/** The frame header at `at`: its rate, channels and length in bytes, or undefined if none. */
function frameAt(
  bytes: Uint8Array,
  at: number,
): { rate: number; channels: number; length: number } | undefined {
  if (at + 4 > bytes.length || bytes[at] !== 0xff || (bytes[at + 1]! & 0xe0) !== 0xe0) return;
  const version = (bytes[at + 1]! >> 3) & 3; // 3 MPEG-1, 2 MPEG-2, 0 MPEG-2.5
  const layer = 4 - ((bytes[at + 1]! >> 1) & 3); // 1, 2 or 3; 4 is reserved
  const bitrate = bytes[at + 2]! >> 4;
  const rate = (RATES as Record<number, number[]>)[version]?.[(bytes[at + 2]! >> 2) & 3];
  if (layer === 4 || rate === undefined || bitrate === 0 || bitrate === 15) return;
  const table = version === 3 ? layer - 1 : layer === 1 ? 3 : 4;
  const bps = KBPS[table]![bitrate - 1]! * 1000;
  const padding = (bytes[at + 2]! >> 1) & 1;
  const length =
    layer === 1
      ? (Math.floor((12 * bps) / rate) + padding) * 4
      : Math.floor(((layer === 3 && version !== 3 ? 72 : 144) * bps) / rate) + padding;
  return { rate, channels: bytes[at + 3]! >> 6 === 3 ? 1 : 2, length };
}

/**
 * The rate and channels every frame of an MP3 names, read from the frame headers after any ID3v2
 * tag up to any trailing ID3v1 or APE tag. A file whose frames disagree, that holds none, or that
 * holds bytes that are no frame is refused, never labelled by one frame of it.
 */
export function mp3Format(bytes: Uint8Array, name = "audio"): { rate: number; channels: number } {
  let at = audioFrameOffset(bytes);
  const tag = (text: string) =>
    Buffer.from(bytes.subarray(at, at + text.length)).toString("latin1") === text;
  let format: { rate: number; channels: number } | undefined;
  while (at < bytes.length) {
    const frame = frameAt(bytes, at);
    if (frame === undefined) {
      if (tag("TAG") || tag("APETAGEX")) break;
      throw new InputError(`${name}: the bytes at offset ${at} are not an MPEG audio frame`);
    }
    if (format === undefined) format = { rate: frame.rate, channels: frame.channels };
    else if (format.rate !== frame.rate || format.channels !== frame.channels)
      throw new InputError(
        `${name}: its frames disagree (${format.rate} Hz, ${format.channels} channels, then ${frame.rate} Hz, ${frame.channels} at offset ${at}); refused rather than mislabelled`,
      );
    at += frame.length;
  }
  if (format === undefined) throw new InputError(`${name} holds no MPEG audio frame`);
  return format;
}

/**
 * Decodes a whole MP3 to 16-bit samples at the rate and channels its frame headers name
 * (`mp3Format`), the encoder's delay and padding dropped (gapless); mpg123 itself always gives two
 * channels at the last frame's rate. Throws an InputError when it is not an MP3, holds no audio, or
 * a frame fails to decode; mpg123 writes such errors to the console, so they are taken into the
 * error instead. The samples are copied to the engine's 64-bit planes.
 */
export async function decodeMp3(bytes: Uint8Array, name = "audio"): Promise<AudioItem> {
  if (!mp3Signature(bytes)) throw new InputError(`${name} is not an MP3`);
  const format = mp3Format(bytes, name);
  const { MPEGDecoder } = await import("mpg123-decoder");
  const decoder = new MPEGDecoder();
  try {
    await decoder.ready;
    // decode() is synchronous: nothing else writes to the console while it runs.
    const write = console.error;
    console.error = () => {};
    let decoded: ReturnType<typeof decoder.decode>;
    try {
      decoded = decoder.decode(bytes);
    } finally {
      console.error = write;
    }
    if (decoded.errors.length > 0)
      throw new InputError(
        `${name}: mpg123 could not decode it: ${[...new Set(decoded.errors.map((e) => e.message))].join("; ")}`,
      );
    if (decoded.samplesDecoded === 0 || decoded.channelData.length === 0)
      throw new InputError(`${name} holds no MP3 audio`);
    return {
      name,
      channels: decoded.channelData
        .slice(0, format.channels)
        .map((plane) => Float64Array.from(plane)),
      sampleRate: format.rate,
      bitDepth: "16",
      meta: {},
    };
  } finally {
    decoder.free();
  }
}
