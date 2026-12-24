import { SoundTouch } from "@soundtouchjs/core";
import { z } from "zod";
import { InputError } from "../errors.ts";
import { type AudioItem, frameCount } from "./engine.ts";
import { mono, resampleChannels } from "./operations.ts";

export const voiceGroupSchema = z
  .strictObject({
    voices: z.number().int().min(2).max(64),
    takes: z.array(z.string().trim().min(1)).max(63).default([]),
    minSize: z.number().min(0.5).max(2).default(0.82),
    maxSize: z.number().min(0.5).max(2).default(1.5),
    delayMs: z.number().min(0).max(1000).default(280),
    width: z.number().min(0).max(1).default(1),
    lead: z.boolean().default(true),
  })
  .refine(
    (g) => g.takes.length < g.voices && g.minSize <= g.maxSize,
    "Each take needs a voice and minSize must not exceed maxSize",
  );

type Group = z.infer<typeof voiceGroupSchema>;

export function voicePlan(group: Group, rate: number, frames: number) {
  const { voices, minSize, maxSize, delayMs, width, lead } = group;
  const last = voices - 1;
  // Leave at least half the timeline audible even for a short creature call.
  const delay = Math.min(Math.floor(frames / 2), Math.round((rate * delayMs) / 1000));
  const seen = new Set<string>();
  return Array.from({ length: voices }, (_, i) => {
    const front = lead && i === 0;
    const copy = i - Number(lead);
    const span = last - Number(lead);
    // Alternate sides so successive takes do not all sit on the same side.
    const rank = copy % 2 === 0 ? copy / 2 : span - (copy - 1) / 2;
    const pan = front ? 0 : width * (span ? (2 * rank) / span - 1 : 1);
    const size = front ? 1 : minSize + (maxSize - minSize) * (span ? copy / span : 1);
    const pitch = 1 / size;
    const delayFrames = Math.round((delay * i) / last);
    const key = JSON.stringify([pitch, delayFrames, pan]);
    if (seen.has(key))
      throw new InputError(
        "Increase the voice group's size range, delay or width to separate voices",
      );
    seen.add(key);
    const gain = front ? 1 : (1 - 0.35 * Math.abs(pan)) / (lead ? 2 * Math.sqrt(last) : 1);
    return { take: i % (group.takes.length + 1), pitch, delayFrames, pan, gain };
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

export async function mixGroup(group: Group, items: AudioItem[], rate: number, stereo: boolean) {
  if (!stereo && group.width)
    throw new InputError("Set audio.channels.sfx to stereo or voiceGroup.width to 0");
  const first = items[0]!;
  const frames = Math.round((frameCount(first) * rate) / first.sampleRate);
  if (!frames || frames * group.voices > 64_000_000)
    throw new InputError("Voice group needs 1 to 64000000 total voice frames");
  const voices = voicePlan(group, rate, frames);
  const takes = [];
  for (const item of items) {
    const channels = mono(item).items[0]!.channels;
    takes.push(
      (item.sampleRate === rate
        ? channels
        : await resampleChannels(channels, item.sampleRate, rate))[0]!.subarray(0, frames),
    );
  }
  const channels = Array.from({ length: stereo ? 2 : 1 }, () => new Float64Array(frames));
  for (const { take, pitch, delayFrames, pan, gain } of voices) {
    const shifted = shiftPitch(takes[take]!, rate, pitch);
    for (const [c, channel] of channels.entries()) {
      const level = gain * (stereo ? Math.sqrt((1 + (c ? pan : -pan)) / 2) : 1);
      for (let i = 0; i < Math.min(frames - delayFrames, shifted.length); i++)
        channel[i + delayFrames]! += shifted[i]! * level;
    }
  }
  // Keep even a sub-400 ms effect (no loudness window) inside PCM range.
  let peak = 1;
  for (const channel of channels)
    for (const sample of channel) peak = Math.max(peak, Math.abs(sample));
  for (const channel of channels) for (let i = 0; i < frames; i++) channel[i]! /= peak;
  return { item: { ...first, channels, sampleRate: rate }, voices };
}
