import { z } from "zod";
import type { Route, Voice } from "./make.ts";

const aura = ["luna", "thalia", "orion", "apollo"];
export const stock = {
  vercel: {
    model: "deepgram/aura-2",
    voices: aura,
    usdPerMillion: 30,
  },
  openrouter: {
    model: "deepgram/aura-2",
    voices: aura.map((name) => `aura-2-${name}-en`),
    usdPerMillion: 30,
  },
  cloudflare: {
    model: "@cf/deepgram/aura-2-en",
    voices: aura,
    usdPerMillion: 30,
  },
};

export const voiceSchema = z.strictObject({
  id: z.string(),
  settings: z.strictObject({ speed: z.number().min(0.25).max(4).default(1) }),
});

const language = z
  .string()
  .max(64)
  .transform((tag, ctx) => {
    try {
      return Intl.getCanonicalLocales(tag)[0]!;
    } catch {
      ctx.addIssue({ code: "custom", message: "invalid language tag" });
      return z.NEVER;
    }
  });
export const direction = {
  language: language.optional(),
  delivery: z.string().trim().min(1).max(1024).optional(),
};
export const history = { auditionedLanguages: z.array(language).max(128).optional() };
export const makeCastSchema = z.strictObject({
  ...history,
  route: z.strictObject({
    gateway: z.enum(["vercel", "openrouter", "cloudflare"]),
    model: z.string(),
    maxCostUsd: z.number(),
  }),
  voice: voiceSchema,
});
export const speechRequest = makeCastSchema.extend({
  kind: z.literal("speech"),
  prompt: z.string(),
  ...direction,
});

/** Bind stock IDs to the exact gateway and model. No free-form provider options or samples. */
export function speechForecastUsd(
  route: Pick<Route, "gateway" | "model">,
  prompt: string,
  voice: Voice,
  ceiling?: number,
) {
  if (!prompt.trim()) return;
  if (isDirected(route.gateway, route.model)) {
    if (
      !directedVoices.includes(voice.id) ||
      (voice.settings.speed ?? 1) !== 1 ||
      Buffer.byteLength(prompt) > 4096
    )
      return;
    // Audio output tokens depend on the performance. Reserve the whole declared bound.
    return ceiling;
  }
  const offer = stock[route.gateway];
  if (offer.model !== route.model || !offer.voices.includes(voice.id)) return;
  if (route.gateway !== "vercel" && (voice.settings.speed ?? 1) !== 1) return;
  // UTF-8 byte count bounds both Unicode scalar and UTF-16 character counts.
  const bytes = Buffer.byteLength(prompt);
  if (bytes > (route.gateway === "vercel" ? 4096 : 2000)) return;
  return (bytes * offer.usdPerMillion) / 1e6;
}

export const directedModel = "google/gemini-3.8-flash-tts";
const directedVoices = ["Kore", "Puck", "Zephyr", "Charon"];

function isDirected(gateway: Route["gateway"], model: string) {
  return gateway === "vercel" && model === directedModel;
}

export function voiceMessage(gateway: Route["gateway"], model: string, id?: string) {
  const offer = isDirected(gateway, model)
    ? { model: directedModel, voices: directedVoices }
    : stock[gateway];
  const { voices } = offer;
  if (model === offer.model && id !== undefined && voices.includes(id)) return;
  return `Available voices on ${gateway}: ${voices.join(", ")}`;
}

export function unsupported(
  route: Pick<Route, "gateway" | "model">,
  options: { delivery?: string; language?: string },
) {
  if (isDirected(route.gateway, route.model)) return;
  if (options.delivery) return "delivery";
  if (options.language && options.language.split("-")[0] !== "en") return "language";
}

export function languageWarning(language?: string, auditionedLanguages?: readonly string[]) {
  return language && !auditionedLanguages?.includes(language)
    ? { warning: "not-auditioned-in-language" as const }
    : {};
}

export const speakerSchema = z.string().trim().min(1).max(128);
export const maxLines = 32;

export function consistentCast(
  lines: readonly {
    speaker: string;
    cast: { voice: Voice; audioGuidance?: number; modelId?: string; route?: Route };
  }[],
) {
  const assigned = new Map<string, string>();
  for (const { speaker, cast } of lines) {
    const id = JSON.stringify([
      cast.modelId ?? cast.route?.model,
      cast.route?.gateway,
      cast.voice.id,
      cast.voice.settings.speed ?? 1,
      cast.audioGuidance,
    ]);
    if (assigned.has(speaker) && assigned.get(speaker) !== id) return false;
    assigned.set(speaker, id);
  }
  return true;
}
