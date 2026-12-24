/**
 * Ogg Opus renditions (docs/audio.md, "Contract"). Encoding is libopus through
 * `@audio/encode-opus` (MIT): its WebAssembly is libopus (BSD-3-Clause), with no native code
 * (docs/decisions/audio.md#audio-hand-off-contract-and-web-renditions-opus-through-audioencode-opus-aac-through-a-pinned-tool). Opus runs at 48 kHz, so a master at another rate is resampled here with the
 * `resample` operation's libsamplerate converter and the package's own resampler passes through.
 * Padding is read back from the bytes written without decoding the audio.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import encodeOpusStream from "@audio/encode-opus";
import { InputError } from "../errors.ts";
import type { AudioItem } from "./engine.ts";
import { frameCount } from "./engine.ts";
import { resampleChannels } from "./operations.ts";
import { oggCodec, oggPackets, readVorbisComments, setOggSerial } from "./vorbis-comments.ts";

/** Opus' sample rate; every Opus rendition is 48 kHz. */
export const OPUS_RATE = 48000;

/** The encoder's defaults: bitrate in kbps, libopus effort 0 to 10 and the application. */
export const OPUS_DEFAULTS = { bitrate: 96, complexity: 10, application: "audio" } as const;

/** The encoder's licences: the wrapper's, and libopus' inside its WebAssembly. */
export const OPUS_ENCODER_LICENSE = "MIT AND BSD-3-Clause";

function encoderVersion(): string {
  const path = fileURLToPath(import.meta.resolve("@audio/encode-opus/package.json"));
  return (JSON.parse(readFileSync(path, "utf8")) as { version: string }).version;
}

/** The encoder as recorded on each Opus it writes: package, version and the OpusTags vendor string. */
export interface OpusEncoder {
  name: "@audio/encode-opus";
  version: string;
  vendor: string;
  license: string;
}

let vendorString: string | undefined;

/** The encoder's identity; its vendor string is read from a real encode, once. */
export async function opusEncoder(): Promise<OpusEncoder> {
  if (vendorString === undefined) {
    const probe = await encodeRaw([new Float32Array(960)], OPUS_DEFAULTS.bitrate);
    vendorString = readVorbisComments(probe).vendor;
  }
  return {
    name: "@audio/encode-opus",
    version: encoderVersion(),
    vendor: vendorString,
    license: OPUS_ENCODER_LICENSE,
  };
}

async function encodeRaw(channels: Float32Array[], bitrate: number): Promise<Uint8Array> {
  const encoder = await encodeOpusStream({
    sampleRate: OPUS_RATE,
    channels: channels.length,
    bitrate,
    complexity: OPUS_DEFAULTS.complexity,
    application: OPUS_DEFAULTS.application,
  });
  try {
    const body = encoder.encode(channels);
    const tail = encoder.flush();
    const out = new Uint8Array(body.length + tail.length);
    out.set(body);
    out.set(tail, body.length);
    return out;
  } finally {
    encoder.free();
  }
}

/** The samples per channel at 48 kHz one Opus packet decodes to (RFC 6716 §3.1). */
function packetSamples(packet: Uint8Array): number {
  const toc = packet[0];
  if (toc === undefined) throw new InputError("encode: the Opus stream has an empty packet");
  const config = toc >> 3;
  const size =
    config < 12
      ? [480, 960, 1920, 2880][config % 4]!
      : config < 16
        ? [480, 960][config % 2]!
        : [120, 240, 480, 960][config % 4]!;
  const code = toc & 3;
  const frames = code === 0 ? 1 : code === 3 ? (packet[1] ?? 0) & 0x3f : 2;
  return size * frames;
}

export interface OpusRendition {
  bytes: Uint8Array;
  sampleRate: 48000;
  channels: number;
  /** The 48 kHz frames fed to the encoder. */
  frames: number;
  /** The decoder's pre-skip, from OpusHead. */
  paddingStartFrames: number;
  /** The frames after the audio, from the final granule position (RFC 7845 §4.4). */
  paddingEndFrames: number;
}

/**
 * Encodes an item as Ogg Opus at 48 kHz and `bitrate` kbps. The package picks a random stream
 * serial number, so the serial is set to `serial` and every page's CRC recomputed: the same
 * samples, bitrate and serial give the same bytes.
 */
export async function encodeOpus(
  item: AudioItem,
  options: { bitrate?: number; serial: number },
): Promise<OpusRendition> {
  if (item.channels.length < 1 || item.channels.length > 2)
    throw new InputError(
      `encode: Ogg Opus renditions are mono or stereo; this sound has ${item.channels.length} channels (fold it with the mono step)`,
    );
  if (frameCount(item) === 0) throw new InputError("encode: the sound has no samples");
  const planes =
    item.sampleRate === OPUS_RATE
      ? item.channels
      : await resampleChannels(item.channels, item.sampleRate, OPUS_RATE);
  const frames = planes[0]!.length;
  const raw = await encodeRaw(
    planes.map((c) => Float32Array.from(c)),
    options.bitrate ?? OPUS_DEFAULTS.bitrate,
  );
  const bytes = setOggSerial(raw, options.serial);

  if (oggCodec(bytes) !== "opus") throw new InputError("encode: the encoder did not write Opus");
  const packets = oggPackets(bytes);
  const head = packets[0]!.data;
  const paddingStartFrames = head[10]! | (head[11]! << 8);
  const audio = packets.slice(2);
  const total = audio.reduce((sum, p) => sum + packetSamples(p.data), 0);
  const paddingEndFrames = total - packets.at(-1)!.granule;
  if (paddingEndFrames < 0 || paddingStartFrames + frames + paddingEndFrames !== total)
    throw new InputError(
      `encode: the Opus padding does not add up: ${paddingStartFrames} + ${frames} + ${paddingEndFrames} frames against ${total} decoded`,
    );
  return {
    bytes,
    sampleRate: OPUS_RATE,
    channels: planes.length,
    frames,
    paddingStartFrames,
    paddingEndFrames,
  };
}
