import { z } from "zod";
import { decodeAudio, deriveAudio, encodeWav, frameCount } from "../audio/engine.ts";
import { silentEdges } from "../audio/speech-timing.ts";
import { ProviderError } from "../errors.ts";
import type { SpeechRequest } from "./provider.ts";

const id = z.string().min(1).max(256);
const catalogue = z.object({
  voices: z.array(
    z.object({
      id: id.optional(),
      voice_id: id.optional(),
      name: z.string(),
      source: z.literal("voicecaster").optional(),
    }),
  ),
});

export function catalogueVoice(content: unknown[], structured: unknown, request: SpeechRequest) {
  const text = z.object({ type: z.literal("text"), text: z.string() });
  const data = structured ?? JSON.parse(text.parse(content[0]).text);
  const { voices } = catalogue.parse(Array.isArray(data) ? { voices: data } : data);
  const wanted = request.voice.id;
  const exact = voices.filter((v) => (v.voice_id ?? v.id) === wanted);
  const matches = exact.length || request.pinned ? exact : voices.filter((v) => v.name === wanted);
  const voice = matches[0];
  const selected = voice?.voice_id ?? voice?.id;
  if (matches.length !== 1 || !selected)
    throw new ProviderError("Choose a unique Sound catalogue voice name or ID.", {
      status: 400,
      providerCode: "sound_voice",
    });
  return selected;
}

export function speechArguments(request: SpeechRequest, voiceId: string) {
  const duration = request.durationS!;
  const seconds = duration < 15 ? 30 : duration;
  const transcript = [];
  // Space copies evenly so even a late final syllable has room to finish.
  const copies = duration < 15 ? Math.max(2, Math.floor(30 / (duration + 1))) : 1;
  for (let i = 0; i < copies; i++) {
    const start = Math.round(((i * seconds) / copies) * 10) / 10;
    transcript.push({ start, end: Math.round((start + duration) * 10) / 10, text: request.prompt });
  }
  const description = [request.language && `Language: ${request.language}.`, request.delivery]
    .filter(Boolean)
    .join(" ");
  return {
    voice_id: voiceId,
    seconds,
    seed: request.seed,
    transcript,
    ...(description && { caption: { description } }),
  };
}

export function firstCopy(bytes: Uint8Array, end: number, next: number) {
  const item = decodeAudio(bytes);
  const rate = item.sampleRate;
  const from = Math.round(end * rate),
    to = Math.round(next * rate);
  if (frameCount(item) <= to) throw new Error("incomplete repeated speech");
  // Only split inside the scheduled gap, with silence on both sides of the cut.
  const pad = Math.round(rate * 0.04);
  let quiet = 0;
  for (let i = from; i < to; i++) {
    quiet = item.channels.every((c) => Math.abs(c[i]!) < 0.001) ? quiet + 1 : 0;
    if (quiet < 2 * pad) continue;
    const channels = item.channels.map((c) => c.slice(0, i + 1 - pad));
    const { lead, trail, frames } = silentEdges({ channels });
    if (lead + trail >= frames) break;
    return encodeWav(
      deriveAudio(
        item,
        channels.map((c) => c.slice(0, frames - Math.max(0, trail - pad))),
      ),
    );
  }
  throw new Error("no safe break between speech copies");
}
