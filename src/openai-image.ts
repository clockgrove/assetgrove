import type { ImagePricing } from "./image-output.ts";

export const DEFAULT_OPENAI_IMAGE = "gpt-image-2.6-sunburst";
export const OPENAI_IMAGE_OUTPUT = {
  openai: { quality: "high", background: "opaque", outputFormat: "png" },
};

// Rounded above the published 1024² counts, including the measured 1,758 at high.
// A 2048² reference measured 1,521 input tokens.
function prices(low: number, medium: number): ImagePricing {
  return {
    textInputUsdPerMillion: 5,
    imageInputUsdPerMillion: 8,
    outputUsdPerMillion: 30,
    referenceTokens: 1600,
    maxReferences: 16,
    outputTokens: { low, medium, high: 2000, xhigh: 3500, max: 8000 },
    unsizedArea: 1.5,
  };
}

export const OPENAI_IMAGE_PRICES: ReadonlyMap<string, ImagePricing> = new Map([
  ["gpt-image-2.5-flare", prices(250, 500)],
  ["gpt-image-2.5-sunburst", prices(250, 500)],
  ["gpt-image-2.6-flare", prices(900, 1500)],
  [DEFAULT_OPENAI_IMAGE, prices(900, 1500)],
]);

/** Both adapter spellings identify the same OpenAI images API. */
export function isOpenAIImage(model: string): boolean {
  return OPENAI_IMAGE_PRICES.has(model.replace(/^openai\//, ""));
}

export function acceptsComplexity(model: string, value: unknown): boolean {
  return (
    isOpenAIImage(model) &&
    model.includes("gpt-image-2.6-") &&
    (value === "low" || value === "medium" || value === "high")
  );
}

export function retiredOpenAIImage(model: string): boolean {
  return /(^|\/)gpt-image-2(?:-2026-04-21)?$/.test(model.trim());
}
