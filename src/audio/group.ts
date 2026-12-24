import { SoundTouch } from "@soundtouchjs/core";
import { z } from "zod";
import { InputError } from "../errors.ts";
import { type AudioItem, frameCount } from "./engine.ts";
import {
  coverPauses,
  eventPlan,
  eventSchema,
  gapBounds,
  randomStream,
  splitEvents,
} from "./events.ts";
import { mono, resampleChannels } from "./operations.ts";

export const voiceGroupSchema = z
  .strictObject({
    voices: z.number().int().min(2).max(64),
    takes: z.array(z.string().trim().min(1)).max(63).default([]),
    minSize: z.number().min(0.5).max(2).default(0.82),
    maxSize: z.number().min(0.5).max(2).default(1.5),
    delayMs: z.number().min(0).max(1000).default(280),
    width: z.number().min(0).max(1).default(1),
    events: eventSchema.optional(),
    lead: z.boolean().default(true),
  })
  .refine(
    (g) => g.takes.length < g.voices && g.minSize <= g.maxSize,
    "Each take needs a voice and minSize must not exceed maxSize",
  );

type Group = z.infer<typeof voiceGroupSchema>;

// Distinct integer gaps need at least 1 + ... + count frames. Shuffle
// their ranks, then distribute the spare frames in proportion to each rank.
function starts(count: number, delay: number, random: () => number) {
  const total = (count * (count + 1)) / 2;
  if (delay < total)
    throw new InputError(
      "Increase delayMs, use a longer clip or reduce voices to allow distinct starts",
    );
  const ranks = Array.from({ length: count }, (_, i) => i + 1);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [ranks[i], ranks[j]] = [ranks[j]!, ranks[i]!];
  }
  const gaps = ranks.map((rank) => Math.floor((delay * rank) / total));
  const spare = delay - gaps.reduce((sum, gap) => sum + gap, 0);
  let at = 0;
  return [0, ...gaps.map((gap, i) => (at += gap + Number(ranks[i]! > count - spare)))];
}

export function voicePlan(group: Group, rate: number, frames: number, seed = 0) {
  const { voices, minSize, maxSize, delayMs, width, lead } = group;
  const last = voices - 1;
  // Whole copies must finish on time without racing through a short call.
  const delay = Math.min(
    Math.floor(frames / (group.events ? 2 : 10)),
    Math.round((rate * delayMs) / 1000),
  );
  const offsets = starts(last, delay, randomStream(seed));
  return Array.from({ length: voices }, (_, i) => {
    const front = lead && i === 0;
    const copy = i - Number(lead);
    const span = last - Number(lead);
    // Alternate sides so successive takes do not all sit on the same side.
    const rank = copy % 2 === 0 ? copy / 2 : span - (copy - 1) / 2;
    const pan = front ? 0 : width * (span ? (2 * rank) / span - 1 : 1);
    const size = front ? 1 : minSize + (maxSize - minSize) * (span ? copy / span : 1);
    const pitch = 1 / size;
    const delayFrames = offsets[i]!;
    const pace = frames / (frames - delayFrames) + (0.015 * i) / last;
    const gain = front ? 1 : (1 - 0.35 * Math.abs(pan)) / (lead ? 2 * Math.sqrt(last) : 1);
    return {
      take: i % (group.takes.length + 1),
      pitch,
      delayFrames,
      pan,
      gain,
      ...(front || group.events ? {} : { pace }),
    };
  });
}

/** SoundTouch compensates tempo internally. Flush its overlap windows with silence. */
export function shiftPitch(samples: Float64Array, rate: number, pitch: number) {
  if (pitch === 1) return samples;
  const processor = new SoundTouch({ sampleRate: rate });
  processor.pitch = pitch;
  const stereo = new Float32Array(2 * (samples.length + rate));
  for (let i = 0; i < samples.length; i++) stereo[2 * i] = stereo[2 * i + 1] = samples[i]!;
  processor.inputBuffer.putSamples(stereo);
  processor.process();
  if (processor.outputBuffer.frameCount < samples.length)
    throw new InputError("Incomplete pitch shift");
  processor.outputBuffer.extract(stereo, 0, samples.length);
  return samples.map((_, i) => stereo[2 * i]!);
}

function addVoice(
  channels: Float64Array[],
  samples: Float64Array,
  start: number,
  pan: number,
  gain: number,
  speed = 1,
) {
  const length = Math.min(channels[0]!.length - start, Math.ceil(samples.length / speed));
  for (const [c, channel] of channels.entries()) {
    const level = gain * (channels.length === 2 ? Math.sqrt((1 + (c ? pan : -pan)) / 2) : 1);
    for (let i = 0; i < length; i++) {
      const position = i * speed;
      const left = Math.floor(position);
      const a = samples[left]!;
      const b = samples[left + 1] ?? a;
      channel[start + i]! += (a + (b - a) * (position - left)) * level;
    }
  }
}

export async function mixGroup(
  group: Group,
  items: (AudioItem & { kind?: string })[],
  rate: number,
  stereo: boolean,
  seed = 0,
  maxDurationS?: number,
) {
  if (group.events && items.some((item) => item.kind === "speech"))
    throw new InputError("Use a whole-take group for speech. Omit voiceGroup.events.");
  if (!stereo && group.width)
    throw new InputError("Set audio.channels.sfx to stereo or voiceGroup.width to 0");
  const first = items[0]!;
  const longest = Math.max(
    ...items.map((item) => Math.round((frameCount(item) * rate) / item.sampleRate)),
  );
  const frames = group.events ? Math.floor((maxDurationS ?? 0) * rate) : longest;
  if (!frames || Math.max(longest, frames) * group.voices > 64_000_000)
    throw new InputError("Voice group needs 1 to 64000000 total voice frames");
  const voices = voicePlan(group, rate, frames, seed);
  const takes: Float64Array[] = [];
  for (const item of items) {
    const channels = mono(item).items[0]!.channels;
    takes.push(
      (item.sampleRate === rate
        ? channels
        : await resampleChannels(channels, item.sampleRate, rate))[0]!,
    );
  }
  const channels = Array.from({ length: stereo ? 2 : 1 }, () => new Float64Array(frames));
  if (group.events) {
    const banks = takes.map((take) => splitEvents(take, rate));
    const random = randomStream(seed);
    let work = 0;
    let coveredEnd = false;
    const settings = group.events;
    const parts = voices.map((voice) => {
      const bank = banks[voice.take]!;
      const hits = [
        ...eventPlan(settings, bank.length, rate, frames, voice.delayFrames, random),
      ].map((hit) => ({
        ...hit,
        length: Math.ceil(bank[hit.index]!.length / (voice.pitch * hit.pitch)),
      }));
      const last = hits.at(-1)!;
      const { length } = last;
      // Let one final impact ring out at the boundary when its cadence permits it.
      const previous = hits.at(-2);
      if (!coveredEnd && previous) {
        const gap = frames - length - previous.start;
        const before = hits.at(-3);
        const { min, max } = gapBounds(last.pace, settings.variation);
        if (gap >= min && gap <= max && (!before || gap !== previous.start - before.start))
          last.start = frames - length;
      }
      coveredEnd ||= last.start + length >= frames;
      return { voice, bank, hits };
    });
    coverPauses(
      parts.map((part) => part.hits),
      settings.variation,
    );
    for (const { voice, bank, hits } of parts) {
      for (const hit of hits) {
        const samples = bank[hit.index]!;
        const speed = voice.pitch * hit.pitch;
        work += Math.min(frames - hit.start, hit.length);
        if (work > 64_000_000)
          throw new InputError("Overlapping events exceed 64 million voice frames");
        addVoice(channels, samples, hit.start, voice.pan, voice.gain * hit.gain, speed);
      }
    }
  } else {
    for (const voice of voices) {
      const pace = voice.pace ?? 1;
      // Compensate for the pitch increase from playing the whole waveform faster.
      const shifted = shiftPitch(takes[voice.take]!, rate, voice.pitch / pace);
      addVoice(channels, shifted, voice.delayFrames, voice.pan, voice.gain, pace);
    }
  }
  // Keep even a sub-400 ms effect (no loudness window) inside PCM range.
  let peak = 1;
  for (const channel of channels)
    for (const sample of channel) peak = Math.max(peak, Math.abs(sample));
  for (const channel of channels) for (let i = 0; i < frames; i++) channel[i]! /= peak;
  return { item: { ...first, channels, sampleRate: rate }, voices };
}
