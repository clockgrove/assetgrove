import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import { InputError } from "../errors.ts";
import type { SceneProfile, SceneResult } from "../make.ts";
import { DIGITAL_SOURCE_TYPES } from "../metadata.ts";
import { directions, placeDirection } from "./direction.ts";
import { type AudioItem, AUDIO_ENGINE, decodeAudio, encodeWav, frameCount } from "./engine.ts";
import { integratedLoudness, truePeak } from "./loudness.ts";
import { AUDIO_IMPLEMENTATIONS, resampleChannels } from "./operations.ts";
import { AUDIO_DEFAULTS, audioLoudnessSchema, audioProfileSchema } from "./profile.ts";
import { decodePart, encodeScene, NeedsFfmpeg, type SceneAac } from "./scene-codecs.ts";

const formats = z
  .array(z.enum(["wav", "vorbis", "opus", "mp3", "aac"]))
  .min(1)
  .max(5)
  .refine((a) => new Set(a).size === a.length);
const key = z.string().min(1);
const sceneSchema = z.strictObject({
  formats: formats.optional(),
  parts: z
    .array(
      z.strictObject({
        id: key,
        file: key,
        role: z.enum(["speech", "effect", "bed"]),
        start: z.union([z.number().nonnegative(), z.strictObject({ after: key })]),
        levelDb: z.number().min(-120).max(60).default(0),
        pan: z.number().min(-1).max(1).default(0),
        direction: z.enum(directions).optional(),
        distanceM: z.number().min(1).default(1),
        speaker: z.string().optional(),
        words: z.string().optional(),
        name: z.string().optional(),
        provenance: z.unknown().optional(),
      }),
    )
    .min(1)
    .max(512),
});
const profileSchema = audioProfileSchema.extend({
  loudness: audioLoudnessSchema,
  delivery: z.object({ formats: formats.optional() }).optional(),
});
type Part = z.infer<typeof sceneSchema>["parts"][number];
type MixClip = {
  part: Pick<Part, "role" | "levelDb" | "pan" | "distanceM" | "direction">;
  channels: Float64Array[];
  start: number;
  end: number;
};
type Clip = MixClip & { part: Part; sha256: string };
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const maxFrames = 30_000_000;

function schedule(clips: Map<string, Clip>) {
  const visiting = new Set<string>();
  function place(clip: Clip): number {
    if (clip.end) return clip.end;
    const { id, start } = clip.part;
    if (visiting.has(id)) throw new InputError("cyclic scene start at " + id);
    visiting.add(id);
    if (typeof start === "object") {
      const previous = clips.get(start.after);
      if (!previous) throw new InputError("unknown part " + start.after);
      clip.start = place(previous);
    }
    clip.end = clip.start + clip.channels[0]!.length;
    if (clip.end > maxFrames) throw new InputError("scene exceeds frame limit");
    visiting.delete(id);
    return clip.end;
  }
  return Math.max(...Array.from(clips.values(), place));
}

function captions(clips: Clip[], rate: number) {
  const transcript: SceneResult["transcript"] = [];
  const missing: SceneResult["missing"] = [];
  for (const { part, start, end } of clips.toSorted((a, b) => a.start - b.start)) {
    const { id, role, speaker, words, name } = part;
    const time = { id, start: start / rate, end: end / rate };
    if (role === "speech") {
      if (!speaker?.trim()) missing.push({ id, field: "speaker" });
      if (!words?.trim()) missing.push({ id, field: "words" });
      transcript.push({
        ...time,
        ...(speaker?.trim() && { speaker }),
        ...(words?.trim() && { words }),
      });
    } else {
      if (!name?.trim()) missing.push({ id, field: "name" });
      transcript.push({ ...time, ...(name?.trim() && { name }) });
    }
  }
  return { transcript, missing };
}

/** Mix consecutive turns at unity before the speech master applies loudness once. */
export async function mixSpeechTurns(turns: AudioItem[]) {
  const first = turns[0]!;
  let frames = 0;
  const clips = turns.map((turn): MixClip => {
    if (turn.sampleRate !== first.sampleRate || turn.channels.length > 2)
      throw new InputError("inconsistent Sound speech format");
    const start = frames;
    frames += frameCount(turn);
    if (frames > maxFrames) throw new InputError("scene exceeds frame limit");
    return {
      part: { role: "speech", levelDb: 0, pan: 0, distanceM: 1 },
      channels: turn.channels,
      start,
      end: frames,
    };
  });
  return { ...first, channels: await mix(clips, frames, first.sampleRate) };
}

async function mix(clips: MixClip[], frames: number, rate: number, signal?: AbortSignal) {
  const left = new Float64Array(frames),
    right = new Float64Array(frames);
  // One envelope for all beds. Overlapping voices never compound attenuation.
  const duck = new Float32Array(frames);
  for (const c of clips) if (c.part.role === "speech") duck.fill(1, c.start, c.end);
  const release = Math.round(rate * 0.1);
  for (let i = 1; i < frames; i++) if (!duck[i]) duck[i] = Math.max(0, duck[i - 1]! - 1 / release);
  for (const { part, channels, start } of clips) {
    const a = channels[0]!,
      b = channels[1] ?? a;
    // In stereo, pan the far channel toward the near one, keeping centre unchanged.
    const stereo = channels.length === 2;
    const pan = part.pan;
    let l = Math.sqrt(1 - (stereo ? Math.max(0, pan) : pan));
    let r = Math.sqrt(1 + (stereo ? Math.min(0, pan) : pan));
    let toLeft = stereo ? Math.sqrt(Math.max(0, -pan)) : 0;
    let toRight = stereo ? Math.sqrt(Math.max(0, pan)) : 0;
    // Stereo pan sums correlated signals. Match the cue against that sum.
    // Mono pan only scales copies of one signal and preserves total power.
    if (stereo && pan !== 0 && part.direction && part.direction !== "front") {
      for (let i = 0; i < a.length; i++) {
        const x = a[i]!,
          y = b[i]!;
        a[i] = x * l + y * toLeft;
        b[i] = y * r + x * toRight;
      }
      l = 1;
      r = 1;
      toLeft = 0;
      toRight = 0;
    }
    const correction = part.direction ? placeDirection(channels, rate, part.direction) : 1;
    const level = (10 ** (part.levelDb / 20) / part.distanceM) * correction;
    for (let i = 0; i < a.length; i++) {
      if (i % 262144 === 0) await setImmediate(undefined, { signal });
      const t = start + i;
      const gain = part.role === "bed" ? 1 - duck[t]! * (1 - 10 ** (-12 / 20)) : 1;
      left[t] = left[t]! + (a[i]! * l + b[i]! * toLeft) * level * gain;
      right[t] = right[t]! + (b[i]! * r + a[i]! * toRight) * level * gain;
    }
  }
  return [left, right];
}

export async function renderScene(
  input: unknown,
  read: (file: string) => Uint8Array | undefined | Promise<Uint8Array>,
  audio: unknown,
  signal: AbortSignal,
  aac?: SceneAac,
): Promise<SceneResult> {
  signal.throwIfAborted();
  const scene = sceneSchema.safeParse(input),
    settings = profileSchema.safeParse(audio);
  if (!scene.success) throw new InputError(scene.error.message);
  if (!settings.success) throw new InputError(settings.error.message);
  const {
    sampleRate = AUDIO_DEFAULTS.sampleRate,
    bitDepth = AUDIO_DEFAULTS.bitDepth,
    loudness,
    delivery,
  } = settings.data;
  const requested = scene.data.formats ?? delivery?.formats ?? ["wav"];
  if (requested.includes("aac") && !aac) throw new NeedsFfmpeg();
  const clips = new Map<string, Clip>();
  let total = 0;
  for (const part of scene.data.parts) {
    await setImmediate(undefined, { signal });
    if (clips.has(part.id)) throw new InputError("duplicate part " + part.id);
    const bytes = await read(part.file);
    if (!bytes) throw new InputError("missing scene file " + part.file);
    const sha256 = hash(bytes);
    const source = await decodePart(bytes, part.file, aac);
    if (source.channels.length < 1 || source.channels.length > 2)
      throw new InputError("scene needs mono or stereo audio");
    total += Math.ceil((frameCount(source) * sampleRate) / source.sampleRate);
    if (total > maxFrames) throw new InputError("scene inputs exceed frame limit");
    const channels =
      source.sampleRate === sampleRate
        ? source.channels
        : await resampleChannels(source.channels, source.sampleRate, sampleRate);
    if (!channels[0]?.length || channels.some((c) => !c.every(Number.isFinite)))
      throw new InputError("invalid samples in " + part.file);
    clips.set(part.id, {
      part,
      channels,
      sha256,
      start: typeof part.start === "number" ? Math.round(part.start * sampleRate) : 0,
      end: 0,
    });
  }
  const frames = schedule(clips),
    ordered = [...clips.values()];
  const channels = await mix(ordered, frames, sampleRate, signal);
  const gained = await AUDIO_IMPLEMENTATIONS["gain"]!(
    { name: "scene", channels, sampleRate, bitDepth, meta: {} },
    { ...loudness, measure: "integrated" },
    {},
  );
  const wav = encodeWav(gained.items[0]!);
  const master = decodeAudio(wav);
  function checkLevels({ channels, sampleRate }: AudioItem, name: string) {
    const lufs = integratedLoudness(channels, sampleRate),
      peak = truePeak(channels, sampleRate);
    if (
      lufs === null ||
      !(Math.abs(lufs - loudness.target) <= loudness.tolerance && peak <= loudness.truePeakCeiling)
    )
      throw new InputError(
        `scene ${name} outside profile loudness or true peak (${lufs} LUFS, ${peak} dBTP)`,
      );
    return { lufs, peak };
  }
  const { lufs, peak } = checkLevels(master, "master");
  const outputs: SceneResult["outputs"] = [];
  for (const format of requested) {
    await setImmediate(undefined, { signal });
    const media = await encodeScene(master, wav, format, aac);
    if (format !== "wav") {
      signal.throwIfAborted();
      checkLevels(await decodePart(media.bytes, format, aac), format);
    }
    outputs.push({ ...media, format, sha256: hash(media.bytes) });
  }
  await setImmediate(undefined, { signal });
  const profile: SceneProfile = {
    sampleRate,
    bitDepth,
    loudness,
    delivery: { formats: requested },
  };
  return {
    outputs,
    ...captions(ordered, sampleRate),
    provenance: {
      engine: AUDIO_ENGINE,
      digitalSourceType: DIGITAL_SOURCE_TYPES.composite,
      profile,
      parts: ordered.map(({ part, sha256, start, end }) => ({
        ...part,
        sha256,
        startFrame: start,
        endFrame: end,
      })),
      gainDb: gained.report!["gainDb"] as number,
      lufs,
      truePeak: peak,
      costUsd: 0,
    },
  };
}
