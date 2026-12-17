/**
 * The audio hand-off contract (docs/audio.md, "Contract"): what `pick` of an audio candidate adds
 * to the hand-off's `output`, so any engine can read a picked sound without a preset. The master's
 * format, loudness and loop points; for a member of a variant set, the set and each member's
 * loudness against the kind's target; and one entry per rendition the profile's `audio.delivery`
 * asks for, with the encoder padding a decoder must drop. Renditions are written beside the master;
 * the hand-off fills their path, hash and `masterSha256` once the master's bytes are final.
 */
import { dirname, join, relative } from "node:path";
import { defaultGate } from "../approvals.ts";
import type { ApprovalGate } from "../approvals.ts";
import { InputError } from "../errors.ts";
import { sha256 } from "../request.ts";
import { libraryConfig, scanCards } from "../library/write.ts";
import { lfsPullCommand, readMedia } from "../library/lfs.ts";
import type { AssetSpec, TargetProfile } from "../types.ts";
import { audioDelivery, makeRenditions } from "./delivery.ts";
import {
  layerFrames,
  layerMediaPath,
  layerSetOf,
  libraryLayerCards,
  stemEditOf,
} from "./layer-set.ts";
import type { LayerCard } from "./layer-set.ts";
import type { AudioItem } from "./engine.ts";
import { decodeAudio, frameCount, readWavLoop } from "./engine.ts";
import { measureLoudness } from "./loudness.ts";
import { OGG_MEDIA_TYPE } from "./ogg.ts";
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
  /** An Ogg rendition: a C2PA sidecar manifest `<name>.c2pa` is signed beside it. */
  credentials?: true;
  /** A rendition of the media: its entry is also recorded in the provenance's `renditions`. */
  rendition?: true;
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
  /**
   * The member's maximum momentary loudness, LUFS; null under the 400 ms window, or when the
   * member could not be measured (then listed in `unmeasured`).
   */
  lufs: number | null;
}

/** `output.variantSet`. */
export interface ContractVariantSet {
  subject: string;
  /** Every member handed off so far, this one included, ordered by asset id. */
  members: VariantSetMember[];
  /** The sfx kind's loudness target and tolerance the members are normalised to. */
  target: number;
  tolerance: number;
  /** The asset ids of the members whose loudness is outside target ± tolerance. */
  outside: string[];
  /** The asset ids of the members whose master could not be read or decoded, so were not judged. */
  unmeasured: string[];
}

/** One member of a layer set, as `output.layerSet.members` lists it. */
export interface LayerSetMember {
  assetId: string;
  /** The member's WAV relative to the target directory, with `/`. */
  path: string;
  /** The WAV's frame count; null when it could not be measured (then listed in `unmeasured`). */
  frames: number | null;
}

/** `output.layerSet`. */
export interface ContractLayerSet {
  /** The asset id of the set's root: the music master the stem edits were made from. */
  root: string;
  /** The root first, then the stem edits ordered by asset id. */
  members: LayerSetMember[];
  /** The asset ids of the members whose WAV could not be read or decoded. */
  unmeasured: string[];
}

/** The set file beside the master that every member's hand-off rewrites (docs/audio.md). */
export const variantSetFileName = (subject: string): string => `${subject}.variant-set.json`;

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

/**
 * Whether an asset id is a member of `subject`'s variant set: the `sfx` spec schema fixes a member's
 * id to `<subject>-NN` with NN from 01 to 99 (src/audio/kinds.ts), so a plain sfx whose id or
 * subject is the subject itself is no member.
 */
export function isVariantId(subject: string, assetId: string): boolean {
  if (!assetId.startsWith(`${subject}-`)) return false;
  return /^(0[1-9]|[1-9][0-9])$/.test(assetId.slice(subject.length + 1));
}

interface MeasuredMember extends VariantSetMember {
  /** Why the member could not be measured; absent when it was. */
  unmeasured?: string;
}

/** The library's other members of the set, read from their cards and WAV masters. */
async function libraryMembers(
  profile: TargetProfile,
  targetDir: string,
  subject: string,
  assetId: string,
): Promise<MeasuredMember[]> {
  const { root } = libraryConfig(profile, targetDir);
  const members: MeasuredMember[] = [];
  for (const card of scanCards(root)) {
    if (card.kind !== "sfx" || card.subject !== subject || card.id === assetId) continue;
    if (!isVariantId(subject, card.id)) continue;
    let lufs: number | null = null;
    let unmeasured: string | undefined;
    if (card.resource === undefined) unmeasured = "its card names no media";
    else {
      const read = await readMedia(join(card.dir, card.resource)).catch(
        (error: unknown) => error as Error,
      );
      if (read instanceof Error) unmeasured = `its WAV cannot be read (${read.message})`;
      else if (read.kind === "lfs-pointer")
        unmeasured = `its WAV is a Git LFS pointer (fetch it with \`${lfsPullCommand(join(card.dir, card.resource))}\`)`;
      else {
        try {
          lufs = loudnessOf(decodeAudio(read.bytes), "sfx").lufs;
        } catch (error) {
          if (!(error instanceof InputError)) throw error;
          unmeasured = `its WAV does not decode (${error.message})`;
        }
      }
    }
    members.push({ assetId: card.id, lufs, ...(unmeasured !== undefined && { unmeasured }) });
  }
  return members;
}

async function variantSetOf(
  profile: TargetProfile,
  spec: AssetSpec,
  targetDir: string,
  own: ContractLoudness,
): Promise<{ set: ContractVariantSet; reasons: Map<string, string> } | undefined> {
  const subject = spec.subject;
  if (spec.kind !== "sfx" || field(spec, "variant") === undefined || subject === undefined)
    return undefined;
  const { target, tolerance } = loudnessFor(audioSettings(profile).loudness, "sfx");
  const measured: MeasuredMember[] = [
    ...(await libraryMembers(profile, targetDir, subject, spec.assetId)),
    { assetId: spec.assetId, lufs: own.lufs },
  ].sort((a, b) => (a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : 0));
  // A member under the 400 ms window has no momentary loudness: true peak alone judges it, so it
  // is never outside the set's loudness. A member that could not be measured is named apart.
  const outside = measured
    .filter((m) => m.lufs !== null && Math.abs(m.lufs - target) > tolerance + 1e-9)
    .map((m) => m.assetId);
  const reasons = new Map(
    measured.flatMap((m) => (m.unmeasured === undefined ? [] : [[m.assetId, m.unmeasured]])),
  );
  const members = measured.map(({ assetId, lufs }) => ({ assetId, lufs }));
  return {
    set: { subject, members, target, tolerance, outside, unmeasured: [...reasons.keys()] },
    reasons,
  };
}

/**
 * A music master prepared earlier in the same batch, as a layer-set member of the later ones: its
 * card is not written yet, so the library does not hold it.
 */
export function preparedLayerCard(input: {
  assetId: string;
  kind: string;
  mediaType: string;
  mediaPath: string;
  bytes: Uint8Array;
  fields: Record<string, unknown>;
}): LayerCard | undefined {
  if (input.kind !== "music" || input.mediaType !== "audio/wav") return undefined;
  const edit = stemEditOf(input.fields["audio"]);
  const frames = input.fields["frames"];
  return {
    id: input.assetId,
    dir: dirname(input.mediaPath),
    media: input.mediaPath,
    sha256: sha256(input.bytes),
    ...(typeof frames === "number" && { frames }),
    ...(edit !== undefined && { edit }),
  };
}

/**
 * `output.layerSet` of a picked music master, or undefined when it is in no set. Read once the
 * master's bytes are final (marked and signed), since a stem edit's card records its parent by
 * that hash; `peers` are the masters prepared before it in the same batch, in place of their cards.
 * A member's card whose resource resolves outside the library root is refused (InputError).
 */
export async function layerSetHandoff(input: {
  profile: TargetProfile;
  spec: AssetSpec;
  targetDir: string;
  /** The master's final bytes. */
  bytes: Uint8Array;
  fields: Record<string, unknown>;
  /** The master's path relative to the target. */
  mediaRel: string;
  peers?: readonly LayerCard[];
}): Promise<{ layerSet: ContractLayerSet; warnings: string[] } | undefined> {
  const { spec, targetDir } = input;
  if (spec.kind !== "music") return undefined;
  const { root } = libraryConfig(input.profile, targetDir);
  const own = preparedLayerCard({
    assetId: spec.assetId,
    kind: "music",
    mediaType: "audio/wav",
    mediaPath: join(targetDir, input.mediaRel),
    bytes: input.bytes,
    fields: input.fields,
  }) as LayerCard;
  const peers = (input.peers ?? []).filter((c) => c.id !== own.id);
  const prepared = new Set([own.id, ...peers.map((c) => c.id)]);
  const cards = [...libraryLayerCards(root).filter((c) => !prepared.has(c.id)), ...peers, own];
  const set = layerSetOf(spec.assetId, cards);
  if (set === undefined) return undefined;
  const members: LayerSetMember[] = [];
  const reasons = new Map<string, string>();
  for (const card of [set.root, ...set.members]) {
    const media = layerMediaPath(card, root);
    const path = media === undefined ? "" : relative(targetDir, media).split("\\").join("/");
    const measured =
      card === own
        ? { frames: own.frames ?? frameCount(decodeAudio(input.bytes, own.id)) }
        : await layerFrames(card, root);
    if ("unmeasured" in measured) {
      reasons.set(card.id, measured.unmeasured);
      members.push({ assetId: card.id, path, frames: null });
    } else members.push({ assetId: card.id, path, frames: measured.frames });
  }
  // The root first, then the stem edits by asset id (`layerSets` orders them so).
  const first = members[0] as LayerSetMember;
  const warnings = [
    ...[...reasons].map(
      ([id, reason]) => `layer set "${set.root.id}": ${id} could not be measured: ${reason}`,
    ),
    ...(first.frames === null
      ? []
      : members
          .filter((m) => m.frames !== null && m.frames !== first.frames)
          .map(
            (m) =>
              `layer set "${set.root.id}": ${m.assetId} has ${m.frames} frames, ${set.root.id} has ${first.frames}`,
          )),
  ];
  return {
    layerSet: { root: set.root.id, members, unmeasured: [...reasons.keys()] },
    warnings,
  };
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
  /** The gate an `aac` rendition's FFmpeg run is approved through; the developer settings' when absent. */
  gate?: ApprovalGate;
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
  const judged = await variantSetOf(profile, spec, input.targetDir, loudness);
  const variantSet = judged?.set;
  const renditions = await makeRenditions(master, delivery, {
    gate: input.gate ?? defaultGate(),
    projectDir: input.targetDir,
  });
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
      ...(r.tool !== undefined && { tool: r.tool }),
    },
    mediaSha256Field: "masterSha256",
    ...(r.mediaType === OGG_MEDIA_TYPE && { credentials: true as const }),
    rendition: true,
  }));
  // Every member's hand-off rewrites the set file, so it lists the whole set handed off so far
  // whichever member an engine reads it from.
  if (variantSet !== undefined)
    sidecars.push({
      name: variantSetFileName(variantSet.subject),
      bytes: new TextEncoder().encode(`${JSON.stringify(variantSet, null, 2)}\n`),
      mediaType: "application/json",
      field: "variantSet.file",
    });
  const fields: Record<string, unknown> = {
    ...input.fields,
    sampleRate: master.sampleRate,
    channels: master.channels.length,
    durationS: frames / master.sampleRate,
    frames,
    loudness,
    ...(loop !== undefined && { loop }),
    ...(variantSet !== undefined && { variantSet: { ...variantSet } }),
    masterInSourceOnly: delivery.masterInSourceOnly,
    renditions: [],
  };
  const warnings: string[] = [];
  if (variantSet !== undefined && variantSet.outside.length > 0)
    warnings.push(
      `variant set "${variantSet.subject}": ${variantSet.outside.join(", ")} ${variantSet.outside.length === 1 ? "is" : "are"} outside ${variantSet.target} ± ${variantSet.tolerance} LUFS (maximum momentary loudness)`,
    );
  for (const [id, reason] of judged?.reasons ?? [])
    warnings.push(
      `variant set "${variantSet!.subject}": ${id} could not be measured, so its loudness was not judged: ${reason}`,
    );
  return { fields, sidecars: [...input.sidecars, ...sidecars], warnings };
}
