/**
 * The audio hand-off contract (docs/audio.md, "Contract"): what `pick` of an audio candidate adds
 * to the hand-off's `output`, so any engine can read a picked sound without a preset. The master's
 * format, loudness and loop points; for a member of a variant set, the set and each member's
 * loudness against the kind's target; and one entry per rendition the profile's `audio.delivery`
 * asks for, with the encoder padding a decoder must drop. Renditions are written beside the master;
 * the hand-off fills their path, hash and `masterSha256` once the master's bytes are final.
 */
import { join } from "node:path";
import { InputError } from "../errors.ts";
import { libraryConfig, scanCards } from "../library/write.ts";
import { readMedia } from "../library/lfs.ts";
import type { AssetSpec, TargetProfile } from "../types.ts";
import { audioDelivery, makeRenditions } from "./delivery.ts";
import type { AudioItem } from "./engine.ts";
import { decodeAudio, frameCount, readWavLoop } from "./engine.ts";
import { measureLoudness } from "./loudness.ts";
import { AUDIO_KINDS, audioSettings, loudnessFor } from "./profile.ts";
import type { AudioKind } from "./profile.ts";

/** A file the hand-off writes beside the media (`TargetWrite.output.sidecars`). */
export interface AudioSidecar {
  name: string;
  bytes: Uint8Array;
  mediaType: string;
  field: string;
  extra?: Record<string, unknown>;
  mediaSha256Field?: string;
}

/** `output.loudness`: integrated for ambience and music, maximum momentary for an sfx. */
export interface ContractLoudness {
  measure: "integrated" | "momentary-max";
  /** LUFS; null when undefined (silence, or an sfx shorter than the 400 ms window). */
  lufs: number | null;
  /** dBTP; null for silence. */
  truePeak: number | null;
}

/** One member of a variant set, as `output.variantSet.members` lists it. */
export interface VariantSetMember {
  assetId: string;
  /** The member's maximum momentary loudness, LUFS; null under the 400 ms window or unreadable. */
  lufs: number | null;
}

/** `output.variantSet`. */
export interface ContractVariantSet {
  subject: string;
  /** Every member, this one included, ordered by asset id. */
  members: VariantSetMember[];
  /** The sfx kind's loudness target and tolerance the members are normalised to. */
  target: number;
  tolerance: number;
  /** The asset ids of the members whose loudness is outside target ± tolerance. */
  outside: string[];
}

const finite = (value: number | null): number | null =>
  value !== null && Number.isFinite(value) ? value : null;

const field = <T>(spec: AssetSpec, name: string): T | undefined =>
  (spec as unknown as Record<string, T | undefined>)[name];

function loudnessOf(item: AudioItem, kind: AudioKind): ContractLoudness {
  const measured = measureLoudness(item.channels, item.sampleRate);
  return kind === "sfx"
    ? {
        measure: "momentary-max",
        lufs: finite(measured.momentaryMax),
        truePeak: finite(measured.truePeak),
      }
    : {
        measure: "integrated",
        lufs: finite(measured.integrated),
        truePeak: finite(measured.truePeak),
      };
}

/** The library's other members of the set, read from their cards and WAV masters. */
async function libraryMembers(
  profile: TargetProfile,
  targetDir: string,
  subject: string,
  assetId: string,
): Promise<VariantSetMember[]> {
  const { root } = libraryConfig(profile, targetDir);
  const members: VariantSetMember[] = [];
  for (const card of scanCards(root)) {
    if (card.kind !== "sfx" || card.subject !== subject || card.id === assetId) continue;
    let lufs: number | null = null;
    if (card.resource !== undefined) {
      const read = await readMedia(join(card.dir, card.resource)).catch(() => undefined);
      if (read !== undefined && read.kind !== "lfs-pointer") {
        try {
          lufs = loudnessOf(decodeAudio(read.bytes), "sfx").lufs;
        } catch (error) {
          if (!(error instanceof InputError)) throw error;
        }
      }
    }
    members.push({ assetId: card.id, lufs });
  }
  return members;
}

async function variantSetOf(
  profile: TargetProfile,
  spec: AssetSpec,
  targetDir: string,
  own: ContractLoudness,
): Promise<ContractVariantSet | undefined> {
  const subject = spec.subject;
  if (spec.kind !== "sfx" || field(spec, "variant") === undefined || subject === undefined)
    return undefined;
  const { target, tolerance } = loudnessFor(audioSettings(profile).loudness, "sfx");
  const members = [
    ...(await libraryMembers(profile, targetDir, subject, spec.assetId)),
    { assetId: spec.assetId, lufs: own.lufs },
  ].sort((a, b) => (a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : 0));
  // A member under the 400 ms window has no momentary loudness: true peak alone judges it, so it
  // is never outside the set's loudness.
  const outside = members
    .filter((m) => m.lufs !== null && Math.abs(m.lufs - target) > tolerance + 1e-9)
    .map((m) => m.assetId);
  return { subject, members, target, tolerance, outside };
}

/** What `pick` hands off for an audio candidate: the contract fields and the rendition files. */
export interface ShapedAudio {
  fields: Record<string, unknown>;
  sidecars: AudioSidecar[];
  /** One line per variant-set member outside the set's loudness; empty otherwise. */
  warnings: string[];
}

/**
 * The contract fields of a picked audio master and the renditions its target asks for. `fields`
 * keeps the candidate's own (`audio`, …) and adds the contract's; each rendition becomes a sidecar
 * whose entry the hand-off completes with its `path`, `sha256` and `masterSha256`.
 */
export async function shapeAudioHandoff(input: {
  profile: TargetProfile;
  spec: AssetSpec;
  targetDir: string;
  bytes: Uint8Array;
  fields: Record<string, unknown>;
  sidecars: AudioSidecar[];
}): Promise<ShapedAudio> {
  const { profile, spec } = input;
  const kind = spec.kind as AudioKind;
  if (!(AUDIO_KINDS as readonly string[]).includes(kind))
    return { fields: input.fields, sidecars: input.sidecars, warnings: [] };
  const delivery = audioDelivery(profile);
  const master = decodeAudio(input.bytes, spec.assetId);
  const frames = frameCount(master);
  const loudness = loudnessOf(master, kind);
  const wavLoop = readWavLoop(input.bytes);
  const tempo = field<{ bpm: number; bars: number; beatsPerBar: number }>(spec, "loop");
  const loop =
    wavLoop === undefined
      ? undefined
      : {
          startFrame: wavLoop.start,
          endFrame: wavLoop.end,
          ...(kind === "music" &&
            tempo !== undefined && {
              bpm: tempo.bpm,
              bars: tempo.bars,
              beatsPerBar: tempo.beatsPerBar,
            }),
        };
  const variantSet = await variantSetOf(profile, spec, input.targetDir, loudness);
  const renditions = await makeRenditions(master, delivery);
  const stem = spec.animationFamily ? `${spec.assetId}-${spec.animationFamily}` : spec.assetId;
  const sidecars: AudioSidecar[] = renditions.map((r, i) => ({
    name: `${stem}.${r.extension}`,
    bytes: r.bytes,
    mediaType: r.mediaType,
    field: `renditions.${i}`,
    extra: {
      format: r.format,
      mediaType: r.mediaType,
      codec: r.codec,
      sampleRate: r.sampleRate,
      channels: r.channels,
      paddingStartFrames: r.paddingStartFrames,
      paddingEndFrames: r.paddingEndFrames,
      recipe: r.recipe,
      encoder: r.encoder,
    },
    mediaSha256Field: "masterSha256",
  }));
  const fields: Record<string, unknown> = {
    ...input.fields,
    sampleRate: master.sampleRate,
    channels: master.channels.length,
    durationS: frames / master.sampleRate,
    frames,
    loudness,
    ...(loop !== undefined && { loop }),
    ...(variantSet !== undefined && { variantSet }),
    masterInSourceOnly: delivery.masterInSourceOnly,
    renditions: [],
  };
  const warnings =
    variantSet === undefined || variantSet.outside.length === 0
      ? []
      : [
          `variant set "${variantSet.subject}": ${variantSet.outside.join(", ")} ${variantSet.outside.length === 1 ? "is" : "are"} outside ${variantSet.target} ± ${variantSet.tolerance} LUFS (maximum momentary loudness)`,
        ];
  return { fields, sidecars: [...input.sidecars, ...sidecars], warnings };
}
