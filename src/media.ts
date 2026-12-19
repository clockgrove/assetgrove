/**
 * A kind's media trait (docs/extensions.md, "Media"): what its output is, `image`, `model` or
 * `audio`. Core features that need a raster (the contact sheet, the frames trait, plan, apply,
 * vary) and the check context ask the trait of a kind, never its name or its output's media type.
 * A registered kind that declares no trait is an image kind, what core assumed before the trait.
 */
import wavefile from "wavefile";
import type { MediaOutput } from "./types.ts";

const { WaveFile } = wavefile;

/** What a kind's output is. */
export type MediaTrait = "image" | "model" | "audio";

/** The trait values a kind may declare. */
export const MEDIA_TRAITS: readonly MediaTrait[] = ["image", "model", "audio"];

/** The kinds whose media traits a feature reads: a registry, or a list of kinds. */
export interface KindMedia {
  readonly kinds: ReadonlyArray<{ readonly kind: string; readonly media?: MediaTrait }>;
}

/** The kind's media trait: its declared one, else `image`; undefined for a kind not registered. */
export function mediaOf(kind: unknown, traits: KindMedia): MediaTrait | undefined {
  if (typeof kind !== "string") return undefined;
  const found = traits.kinds.find((k) => k.kind === kind);
  return found === undefined ? undefined : (found.media ?? "image");
}

/**
 * What an audio kind's checks read of a candidate: its decoded PCM, one array per channel with
 * samples from −1 to 1, its sample rate and its channel layout.
 */
export interface AudioContext {
  /** One array of samples per channel, each from −1 to 1. */
  channels: Float32Array[];
  sampleRate: number;
  channelCount: number;
  /** `mono`, `stereo`, or `<n> channels`. */
  layout: string;
  /** The file's bit depth as wavefile names it: `8`, `16`, `24`, `32` or `32f`, `64`. */
  bitDepth: string;
}

/** The layout name of a channel count. */
export function channelLayout(count: number): string {
  return count === 1 ? "mono" : count === 2 ? "stereo" : `${count} channels`;
}

/**
 * Decodes a WAV with wavefile; throws when the bytes are not a PCM or float WAV it reads. Samples
 * are read once in the file's own depth and scaled to −1..1 as wavefile's `toBitDepth("32f")`
 * scales them: that conversion repacks the whole file twice, many seconds of blocked event loop for
 * a track (#1232), so it serves only the compressed depths (`4`, `8a`, `8m`) this scaling can't read.
 */
export function decodeWav(bytes: Uint8Array): AudioContext {
  const wav = new WaveFile(bytes);
  // Read before any conversion, which rebuilds the header.
  const { numChannels, sampleRate } = wav.fmt as { numChannels: number; sampleRate: number };
  const bitDepth = wav.bitDepth;
  const float = bitDepth === "32f" || bitDepth === "64";
  // `4` is IMA ADPCM, not 4-bit PCM; wavefile reads PCM from 8 bits.
  const bits = !float && /^\d+$/.test(bitDepth) && bitDepth !== "4" ? Number(bitDepth) : undefined;
  if (bits === undefined && !float) wav.toBitDepth("32f");
  const read = wav.getSamples(false, Float64Array) as unknown as Float64Array | Float64Array[];
  const raw = numChannels === 1 ? [read as Float64Array] : (read as Float64Array[]);
  const channels = raw.map((samples) => {
    const out = new Float32Array(samples.length);
    if (bits === undefined) {
      out.set(samples);
      return out;
    }
    // An 8-bit WAV is unsigned; wider ones are signed. Positive samples scale by the largest value.
    const [offset, min, max] = [bits === 8 ? 128 : 0, 2 ** (bits - 1), 2 ** (bits - 1) - 1];
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i]! - offset;
      out[i] = s > 0 ? s / max : s / min;
    }
    return out;
  });
  return {
    channels,
    sampleRate,
    channelCount: numChannels,
    layout: channelLayout(numChannels),
    bitDepth,
  };
}

/** The check context a kind's media trait adds for one output: an audio kind's decoded WAV. */
export function mediaCheckContext(
  media: MediaTrait | undefined,
  output: MediaOutput,
): { audio?: AudioContext } {
  if (media !== "audio") return {};
  return { audio: decodeWav(output.bytes) };
}
