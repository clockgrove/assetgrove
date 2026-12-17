/**
 * A provider's MP3 (Lyria 4 through OpenRouter, #1115), decoded for a kind's recipe. The decoder is
 * `mpg123-decoder`, mpg123 compiled to WebAssembly (docs/decisions.md), imported on first use so a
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

/**
 * Decodes a whole MP3 to 16-bit samples at its own rate and channels, the encoder's delay and
 * padding dropped (gapless). Throws an InputError when it is not an MP3 or holds no audio.
 */
export async function decodeMp3(bytes: Uint8Array, name = "audio"): Promise<AudioItem> {
  if (!mp3Signature(bytes)) throw new InputError(`${name} is not an MP3`);
  const { MPEGDecoder } = await import("mpg123-decoder");
  const decoder = new MPEGDecoder();
  try {
    await decoder.ready;
    const decoded = decoder.decode(bytes);
    if (decoded.samplesDecoded === 0 || decoded.channelData.length === 0)
      throw new InputError(`${name} holds no MP3 audio`);
    return {
      name,
      channels: decoded.channelData.map((plane) => Float64Array.from(plane)),
      sampleRate: decoded.sampleRate,
      bitDepth: "16",
      meta: {},
    };
  } finally {
    decoder.free();
  }
}
