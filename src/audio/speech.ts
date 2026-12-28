import { z } from "zod";
import { InputError } from "../errors.ts";
import type { Generator } from "../generators/generator.ts";
import { CORE_PROFILE_SCHEMA } from "../generators/spec-schema.ts";
import type { Route } from "../routes.ts";
import { mixSpeechTurns } from "./scene.ts";
import { MAX_SPEECH_SECONDS } from "./speech-line.ts";
import { speechPrice } from "./speech-price.ts";
import { alignSpeech } from "./speech-timing.ts";
import {
  voiceSchema,
  voiceMessage,
  direction,
  history,
  languageWarning,
  speakerSchema,
  maxLines,
  consistentCast,
} from "../speech.ts";
import type { AssetSpec } from "../types.ts";
import { AUDIO_GUIDANCE } from "../audio-parameters.ts";
import { AUDIO_CHECKS } from "./checks.ts";
import { decodeAudio, deriveAudio, frameCount, type AudioItem } from "./engine.ts";
import { masterOf } from "./kinds.ts";
import { audioSettings } from "./profile.ts";

const base = {
  kind: z.literal("speech"),
  assetId: z.string().min(1),
  seed: z.number().int().nonnegative().optional(),
  subject: z.string().optional(),
};
const line = {
  durationS: z.number().min(0.1).max(MAX_SPEECH_SECONDS).multipleOf(0.1).optional(),
  transcript: z.string().min(1),
  ...direction,
};
const castSchema = z.strictObject({
  audioGuidance: AUDIO_GUIDANCE.optional(),
  providerId: z.string(),
  gateway: z.enum(["vercel", "openrouter", "cloudflare", "codex-sound"]),
  modelId: z.string(),
  voice: voiceSchema,
  ...history,
});
const specSchema = z.union([
  z.strictObject({
    ...base,
    ...line,
    audioGuidance: AUDIO_GUIDANCE.optional(),
    voices: z.array(voiceSchema).min(1).max(6),
  }),
  z.strictObject({ ...base, ...line, cast: castSchema }),
  z.strictObject({
    ...base,
    lines: z
      .array(z.strictObject({ ...line, speaker: speakerSchema, cast: castSchema }))
      .min(1)
      .max(maxLines),
  }),
]);

export function speechTexts(spec: AssetSpec) {
  const parsed = specSchema.parse(spec);
  return ("lines" in parsed ? parsed.lines : [parsed]).flatMap(({ transcript, delivery }) =>
    delivery ? [transcript, delivery] : [transcript],
  );
}

/** Each candidate is a list of turns. Validate the entire cast before planning any spend. */
function candidates(spec: AssetSpec, route: Route | undefined) {
  const parsed = specSchema.parse(spec);
  if (!route?.speechGateway || !route.provider)
    throw new InputError("configure routes.speech for a stock speech model");
  const { speechGateway: gateway, provider: providerId, model: modelId } = route;
  function turn(
    input: {
      durationS?: number;
      transcript: string;
      delivery?: string;
      language?: string;
      speaker?: string;
    },
    cast: z.infer<typeof castSchema>,
  ) {
    if (cast.providerId !== providerId || cast.modelId !== modelId || cast.gateway !== gateway) {
      const message = "the cast voice requires its original speech route";
      throw new InputError(
        gateway === "codex-sound" ? message : `${message}. ${voiceMessage(gateway, modelId)}`,
      );
    }
    const { transcript, language, delivery, speaker } = input;
    if (!route?.codexSound && cast.audioGuidance !== undefined)
      throw new InputError("audioGuidance requires Codex Sound speech");
    if (!route?.codexSound && (input.durationS !== undefined || parsed.seed !== undefined))
      throw new InputError("durationS and seed require Codex Sound speech");
    const options = {
      ...(route?.codexSound && {
        ...(cast.audioGuidance !== undefined && { audioGuidance: cast.audioGuidance }),
        durationS:
          input.durationS ??
          Math.ceil(
            Math.max(
              transcript.trim().split(/\s+/u).length / 2.3,
              Array.from(transcript).length / 13,
            ),
          ) + 1,
      }),
      ...(language && { language }),
      ...(delivery && { delivery }),
    };
    if (options.durationS && options.durationS > MAX_SPEECH_SECONDS)
      throw new InputError(`Sound speech exceeds ${MAX_SPEECH_SECONDS} seconds`);
    const estimatedCostUsd = speechPrice(route!, transcript, cast.voice, options);
    return {
      cast,
      transcript,
      options,
      speaker,
      estimatedCostUsd,
      seed: parsed.seed,
    };
  }
  if ("lines" in parsed) {
    if (!consistentCast(parsed.lines)) throw new InputError("a speaker must keep the same voice");
    const turns = parsed.lines.map((item) => turn(item, item.cast));
    const tenths = turns.reduce((sum, t) => sum + Math.round((t.options.durationS ?? 0) * 10), 0);
    if (tenths > MAX_SPEECH_SECONDS * 10)
      throw new InputError(`Sound scene exceeds ${MAX_SPEECH_SECONDS} seconds`);
    return [turns];
  }
  if ("cast" in parsed) return [[turn(parsed, parsed.cast)]];
  if (new Set(parsed.voices.map((v) => v.id)).size !== parsed.voices.length)
    throw new InputError("each stock voice may audition once");
  return parsed.voices.map((voice) => [
    turn(parsed, {
      providerId,
      gateway,
      modelId,
      voice,
      ...(parsed.audioGuidance !== undefined && { audioGuidance: parsed.audioGuidance }),
      ...(parsed.language && { auditionedLanguages: [parsed.language] }),
    }),
  ]);
}

function joinTurns(clips: AudioItem[]) {
  const first = clips[0]!;
  if (clips.length === 1) return first;
  if (
    clips.some(
      (c) => c.sampleRate !== first.sampleRate || c.channels.length !== first.channels.length,
    )
  )
    throw new InputError("the speech route returned inconsistent audio formats");
  const frames = clips.reduce((n, c) => n + frameCount(c), 0);
  return deriveAudio(
    first,
    first.channels.map((_, index) => {
      const channel = new Float64Array(frames);
      let offset = 0;
      for (const clip of clips) {
        channel.set(clip.channels[index]!, offset);
        offset += frameCount(clip);
      }
      return channel;
    }),
  );
}

export const speechGenerator: Generator = {
  kind: "speech",
  media: "audio",
  checks: AUDIO_CHECKS,
  specSchema,
  profileSchema: CORE_PROFILE_SCHEMA,
  operations: { speech: "speech" },
  planCandidate(spec, profile, routes) {
    audioSettings(profile);
    return candidates(spec, routes["speech"])[0]!.map(({ cast, estimatedCostUsd }) => ({
      operation: "speech",
      model: cast.modelId,
      estimatedCostUsd,
    }));
  },
  async generate({ spec, profile, index, call, seed }) {
    const route = call.route("speech");
    const turns = candidates(spec, route)[index]!;
    const clips: AudioItem[] = [];
    const marks: (import("../make.ts").SpeechMarks | undefined)[] = [];
    for (const turn of turns) {
      const wav = await call.speech(turn.transcript, turn.cast.voice, {
        ...turn.options,
        ...(route.codexSound && { seed: turn.seed ?? seed }),
      });
      if (wav.voiceId) turn.cast.voice.id = wav.voiceId;
      marks.push(wav.speechMarks);
      clips.push(decodeAudio(wav.bytes, spec.assetId));
    }
    const source =
      route.codexSound && clips.length > 1 ? await mixSpeechTurns(clips) : joinTurns(clips);
    const { output, parameters } = await masterOf(spec, profile, source);
    const master = decodeAudio(output.bytes);
    // Keeping a late syllable can extend a turn beyond its scheduled end.
    if (route.codexSound && frameCount(master) > MAX_SPEECH_SECONDS * master.sampleRate)
      throw new InputError(`Sound master exceeds ${MAX_SPEECH_SECONDS} seconds`);
    let frames = 0;
    const boundary = () => Math.round((frames * master.sampleRate) / source.sampleRate);
    const lines = turns.map(({ cast, speaker, transcript, options }, i) => {
      const from = boundary();
      frames += frameCount(clips[i]!);
      const to = i + 1 === turns.length ? frameCount(master) : boundary();
      const timing = marks[i]
        ? alignSpeech(clips[i]!, transcript, 0, marks[i], { from, to, rate: master.sampleRate })
        : alignSpeech(
            {
              sampleRate: master.sampleRate,
              channels: master.channels.map((c) => c.subarray(from, to)),
            },
            transcript,
            from / master.sampleRate,
          );
      return {
        cast,
        ...options,
        ...languageWarning(options.language, cast.auditionedLanguages),
        timing,
        ...(speaker && { speaker, words: transcript }),
      };
    });
    const transcript = turns.map((t) => t.transcript).join("\n");
    const fields = { transcript, ...(turns[0]!.speaker ? { lines } : lines[0]!) };
    output.fields = { ...output.fields, ...fields };
    return {
      output,
      prompt: transcript,
      parameters: { ...parameters, ...fields },
      qa: { passed: true, reasons: [] },
    };
  },
};
