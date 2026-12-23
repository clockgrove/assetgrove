import { z } from "zod";
import { InputError } from "../errors.ts";
import type { Generator } from "../generators/generator.ts";
import { CORE_PROFILE_SCHEMA } from "../generators/spec-schema.ts";
import type { Route } from "../routes.ts";
import { speechForecastUsd, voiceSchema } from "../speech.ts";
import type { AssetSpec } from "../types.ts";
import { AUDIO_CHECKS } from "./checks.ts";
import { decodeAudio } from "./engine.ts";
import { masterOf } from "./kinds.ts";
import { audioSettings } from "./profile.ts";

const line = {
  kind: z.literal("speech"),
  assetId: z.string().min(1),
  subject: z.string().optional(),
  transcript: z.string().min(1),
};
const castSchema = z.strictObject({
  providerId: z.string(),
  gateway: z.enum(["vercel", "openrouter", "cloudflare"]),
  modelId: z.string(),
  voice: voiceSchema,
});
const specSchema = z.union([
  z.strictObject({ ...line, voices: z.array(voiceSchema).min(1).max(6) }),
  z.strictObject({ ...line, cast: castSchema }),
]);

/** A saved cast pins the route. Only developer settings can select it. */
function audition(spec: AssetSpec, route: Route | undefined) {
  const parsed = specSchema.parse(spec);
  const { transcript } = parsed;
  if (!route?.speechGateway || !route.provider)
    throw new InputError("configure routes.speech for a stock speech model");
  const { speechGateway: gateway, provider: providerId, model: modelId } = route;
  if (
    "cast" in parsed &&
    (parsed.cast.providerId !== providerId ||
      parsed.cast.modelId !== modelId ||
      parsed.cast.gateway !== gateway)
  )
    throw new InputError("the cast voice requires its original speech route");
  const voices = "cast" in parsed ? [parsed.cast.voice] : parsed.voices;
  if (new Set(voices.map((v) => v.id)).size !== voices.length)
    throw new InputError("each stock voice may audition once");
  return voices.map((voice) => {
    const estimatedCostUsd = speechForecastUsd({ gateway, model: modelId }, transcript, voice);
    if (estimatedCostUsd === undefined)
      throw new InputError("unsupported stock voice, settings or transcript length");
    return { cast: { providerId, gateway, modelId, voice }, transcript, estimatedCostUsd };
  });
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
    // All voices on this route have the same per-character price.
    const first = audition(spec, routes["speech"])[0]!;
    return [
      { operation: "speech", model: first.cast.modelId, estimatedCostUsd: first.estimatedCostUsd },
    ];
  },
  async generate({ spec, profile, index, call }) {
    const { cast, transcript } = audition(spec, call.route("speech"))[index]!;
    const wav = await call.speech(transcript, cast.voice);
    const { output, parameters } = await masterOf(
      spec,
      profile,
      decodeAudio(wav.bytes, spec.assetId),
    );
    output.fields = { ...output.fields, cast, transcript };
    return {
      output,
      prompt: transcript,
      parameters: { ...parameters, cast, transcript },
      qa: { passed: true, reasons: [] },
    };
  },
};
