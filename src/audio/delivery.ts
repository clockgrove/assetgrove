/**
 * What a target ships of a picked sound (docs/audio.md, "Contract"): the profile's
 * `audio.delivery` lists the formats, each made from the WAV master as a rendition whose recipe
 * and encoder are recorded. `wav` is the master itself, the default and today's behaviour;
 * `vorbis` is the Ogg Vorbis rendition `encode` makes; `opus` is Ogg Opus at 48 kHz; `aac` is
 * AAC-LC in `.m4a` at 48 kHz, made by an approved FFmpeg run (src/audio/aac.ts).
 * `masterInSourceOnly` keeps the master in the library and hands off the renditions alone.
 */
import { InputError } from "../errors.ts";
import type { TargetProfile } from "../types.ts";
import { audioDeliverySchema } from "./profile.ts";
import type { DeliveryFormat } from "./profile.ts";
import type { AudioItem } from "./engine.ts";
import { sampleHash } from "./engine.ts";
import type { ApprovalGate } from "../approvals.ts";
import type { ToolStep } from "../extension/tools.ts";
import { AAC_DEFAULTS, AAC_MEDIA_TYPE, encodeAac } from "./aac.ts";
import { encodeOgg, OGG_MEDIA_TYPE, OGG_QUALITY, oggEncoder } from "./ogg.ts";
import { encodeOpus, OPUS_DEFAULTS, opusEncoder } from "./opus.ts";

/** The `audio.delivery` block with its defaults. */
export interface AudioDelivery {
  formats: DeliveryFormat[];
  masterInSourceOnly: boolean;
}

/** The profile's `audio.delivery`: the master WAV alone when the block is absent. */
export function audioDelivery(profile: TargetProfile): AudioDelivery {
  const parsed = audioDeliverySchema.safeParse(
    (profile.audio as Record<string, unknown> | undefined)?.["delivery"] ?? {},
  );
  if (!parsed.success)
    throw new InputError(
      `the target profile "${profile.name}" has an invalid audio.delivery block: ${parsed.error.issues
        .map((issue) => `audio.delivery.${issue.path.join(".")}: ${issue.message}`)
        .join("; ")}`,
    );
  return {
    formats: parsed.data.formats ?? ["wav"],
    masterInSourceOnly: parsed.data.masterInSourceOnly ?? false,
  };
}

export const RENDITION_EXTENSION = { vorbis: "ogg", aac: "m4a", opus: "opus" } as const;

/** An encoder as a rendition records it. */
export interface RenditionEncoder {
  name: string;
  version: string;
  vendor: string;
  license: string;
  /** The executable's hash, for an encoder that is a pinned tool. */
  sha256?: string;
}

/** One rendition made from a master, before the hand-off writes it. */
export interface AudioRendition {
  format: Exclude<DeliveryFormat, "wav">;
  extension: string;
  mediaType: string;
  /** The codec in the container: `vorbis`, `opus` or `aac`. */
  codec: string;
  bytes: Uint8Array;
  sampleRate: number;
  channels: number;
  /** Frames a decoder must drop from the start (Opus pre-skip), at `sampleRate`. */
  paddingStartFrames: number;
  /** Frames a decoder must drop from the end (past the last granule position), at `sampleRate`. */
  paddingEndFrames: number;
  /** The recipe that made it from the master, with every setting resolved. */
  recipe: { op: string; params: Record<string, unknown> }[];
  encoder: RenditionEncoder;
  /** The approved tool run that made it, for a rendition a pinned tool encodes. */
  tool?: ToolStep;
}

/** An Ogg stream serial from the master's samples, so the same sound encodes to the same bytes. */
const serialOf = (item: AudioItem): number => Number.parseInt(sampleHash(item).slice(0, 8), 16);

/**
 * Makes each rendition the delivery lists from the master's samples, in the order listed; `wav`
 * makes none, since it is the master itself.
 */
export async function makeRenditions(
  master: AudioItem,
  delivery: AudioDelivery,
  run?: { gate: ApprovalGate; projectDir: string },
): Promise<AudioRendition[]> {
  const out: AudioRendition[] = [];
  for (const format of delivery.formats) {
    if (format === "wav") continue;
    if (format === "vorbis") {
      const quality = OGG_QUALITY.default;
      out.push({
        format,
        extension: RENDITION_EXTENSION[format],
        mediaType: OGG_MEDIA_TYPE,
        codec: "vorbis",
        bytes: await encodeOgg(master, quality, serialOf(master)),
        sampleRate: master.sampleRate,
        channels: master.channels.length,
        // libvorbis' Ogg carries its own end trim in the last granule and has no pre-skip; the
        // test decodes it to the master's frame count.
        paddingStartFrames: 0,
        paddingEndFrames: 0,
        recipe: [{ op: "encode", params: { quality } }],
        encoder: await oggEncoder(),
      });
      continue;
    }
    if (format === "aac") {
      if (run === undefined)
        throw new InputError(
          "an aac rendition runs FFmpeg, which needs the approval gate and project",
        );
      const made = await encodeAac(master, run);
      const { bitrate } = AAC_DEFAULTS;
      out.push({
        format,
        extension: RENDITION_EXTENSION[format],
        mediaType: AAC_MEDIA_TYPE,
        codec: "aac",
        bytes: made.bytes,
        sampleRate: made.sampleRate,
        channels: made.channels,
        paddingStartFrames: made.paddingStartFrames,
        paddingEndFrames: made.paddingEndFrames,
        recipe: [
          ...(master.sampleRate === made.sampleRate
            ? []
            : [{ op: "resample", params: { sampleRate: made.sampleRate } }]),
          { op: "encode-aac", params: { bitrate, profile: "LC" } },
        ],
        encoder: made.encoder,
        tool: made.tool,
      });
      continue;
    }
    const { bitrate, complexity, application } = OPUS_DEFAULTS;
    const made = await encodeOpus(master, { bitrate, serial: serialOf(master) });
    out.push({
      format,
      extension: RENDITION_EXTENSION[format],
      mediaType: OGG_MEDIA_TYPE,
      codec: "opus",
      bytes: made.bytes,
      sampleRate: made.sampleRate,
      channels: made.channels,
      paddingStartFrames: made.paddingStartFrames,
      paddingEndFrames: made.paddingEndFrames,
      recipe: [
        ...(master.sampleRate === made.sampleRate
          ? []
          : [{ op: "resample", params: { sampleRate: made.sampleRate } }]),
        { op: "encode-opus", params: { bitrate, complexity, application } },
      ],
      encoder: await opusEncoder(),
    });
  }
  return out;
}
