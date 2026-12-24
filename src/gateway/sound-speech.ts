import { decodeAudio, deriveAudio, encodeWav, frameCount } from "../audio/engine.ts";
import { silentEdges } from "../audio/speech-timing.ts";
import { ProviderError } from "../errors.ts";
import type { SpeechRequest } from "./provider.ts";

/** The voice's ID, as Sound lists it. Its catalogue gives descriptions but no names. */
export function voiceIdOf(request: SpeechRequest) {
  const { id } = request.voice;
  if (!/^voice_\w{1,200}$/.test(id))
    throw new ProviderError(
      "Use a Sound voice ID, such as voice_vc_1a2b. Ask Codex to list them.",
      {
        status: 400,
        providerCode: "sound_voice",
      },
    );
  return id;
}

export function soundSampling({
  seed,
  audioGuidance,
}: Pick<SpeechRequest, "seed" | "audioGuidance">) {
  return {
    ...(seed !== undefined && { seed }),
    ...(audioGuidance !== undefined && { sampling: { audio_guidance: audioGuidance } }),
  };
}

export function speechArguments(request: SpeechRequest, voiceId: string) {
  const duration = request.durationS;
  if (!duration) throw new Error("missing Sound speech duration");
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
    ...soundSampling(request),
    transcript,
    ...(description && { caption: { description } }),
  };
}

class SoundTrimError extends ProviderError {
  readonly suggestedDurationS: number;

  constructor(line: string, end: number) {
    const suggested = Math.min(15, end + 1).toFixed(1);
    super(
      `No safe break between Sound copies for ${JSON.stringify(line)}. Try durationS ${suggested}.`,
      { status: 400, providerCode: "sound_trim" },
    );
    this.suggestedDurationS = Number(suggested);
  }
}

export function firstCopy(bytes: Uint8Array, end: number, next: number, line?: string) {
  const item = decodeAudio(bytes);
  const rate = item.sampleRate;
  const from = Math.round(end * rate),
    to = Math.round(next * rate);
  // A pause between words can cross the requested end. Keep speech that
  // spills past it and require a quiet tail before the next scheduled copy.
  const pad = Math.round(rate * 0.04);
  if (frameCount(item) > to && to - from >= 2 * pad) {
    const channels = item.channels.map((c) => c.subarray(0, to));
    const { lead, trail, frames } = silentEdges({ channels });
    if (lead + trail < frames && trail >= 2 * pad)
      return encodeWav(
        deriveAudio(
          item,
          channels.map((c) => c.subarray(0, Math.max(from, frames - trail + pad))),
        ),
      );
  }
  throw new SoundTrimError(line ?? "this line", end);
}
