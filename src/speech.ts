import { z } from "zod";
import type { Route, Voice } from "./make.ts";

const aura = ["luna", "thalia", "orion", "apollo"];
export const stock = {
  vercel: {
    model: "openai/tts-1",
    voices: ["alloy", "echo", "fable", "onyx", "nova", "shimmer"],
    usdPerMillion: 15,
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

export const speechRequest = z.strictObject({
  kind: z.literal("speech"),
  route: z.strictObject({
    gateway: z.enum(["vercel", "openrouter", "cloudflare"]),
    model: z.string(),
    maxCostUsd: z.number(),
  }),
  prompt: z.string(),
  voice: voiceSchema,
});

/** Bind stock IDs to the exact gateway and model. No free-form provider options or samples. */
export function speechForecastUsd(
  route: Pick<Route, "gateway" | "model">,
  prompt: string,
  voice: Voice,
) {
  if (!prompt.trim()) return;
  const offer = stock[route.gateway];
  if (offer.model !== route.model || !offer.voices.includes(voice.id)) return;
  if (route.gateway !== "vercel" && (voice.settings.speed ?? 1) !== 1) return;
  // UTF-8 byte count bounds both Unicode scalar and UTF-16 character counts.
  const bytes = Buffer.byteLength(prompt);
  if (bytes > (route.gateway === "vercel" ? 4096 : 2000)) return;
  return (bytes * offer.usdPerMillion) / 1e6;
}
