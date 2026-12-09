/**
 * Image models a provider serves as language models that return images as files (#862): the
 * gateway's Gemini image models. A route to one carries its limits and prices (`Route.imageModel`),
 * so a size, ratio, seed or reference count it would reject is refused before any reservation, and
 * each call is forecast at its worst case from the provider's listed prices.
 */

/** A language-served image model's limits and listed prices. */
export interface ImageModel {
  /** Why the model takes no seed; a route to it that sends one is refused. */
  noSeed: string;
  /** The aspect ratios it takes, as `W:H` the way the model names them (`21:9`). */
  aspectRatios: readonly string[];
  /** The output size tiers it takes, smallest first, each with its edge in px and its price. */
  sizeTiers: readonly { tier: string; edgePx: number; usd: number }[];
  /** The most reference images one call takes. */
  maxReferences: number;
  /** USD per million input tokens. */
  inputUsdPerMillion: number;
  /** USD per million output tokens: thinking and text; the image is billed at its tier's price. */
  outputUsdPerMillion: number;
  /** The most input tokens one reference image counts as. */
  imageInputTokens: number;
  /** The thinking cap sent as the call's `maxOutputTokens`: thinking and text, not the image. */
  maxOutputTokens: number;
}

/** The settings a language-served image call sends, recorded in its provenance. */
export interface LanguageImageSettings {
  aspectRatio?: string;
  imageSize?: string;
  maxOutputTokens: number;
}

/** The plan's allowance for an image prompt, whose text the plan does not have yet. */
export const IMAGE_PLAN_PROMPT_BYTES = 8192;

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** The size tier a route's own `providerOptions.google` image entry asks for, if any (#862). */
function ownImageSize(own: Readonly<Record<string, Record<string, unknown>>> | undefined) {
  const google = own?.["google"];
  const config = google?.["imageConfig"] as { imageSize?: unknown } | undefined;
  const format = Array.isArray(google?.["responseFormat"]) ? google["responseFormat"] : [];
  const image = format.find(
    (f): f is { imageSize?: unknown } =>
      f !== null && typeof f === "object" && (f as { type?: unknown }).type === "image",
  );
  const size = image?.imageSize ?? config?.imageSize;
  return size === undefined ? undefined : String(size);
}

/**
 * The settings a route's `size` (`WxH` in px) is sent as: its ratio in lowest terms and the smallest
 * size tier whose area holds it. Without a size, no ratio, and the tier the route's own
 * `providerOptions` ask for, else 1K: a tier is always sent, so the call is forecast at the tier it
 * gets. Returns the reason when the model takes neither that ratio nor that tier.
 */
export function languageImageSettings(
  model: ImageModel,
  size: string | undefined,
  own?: Readonly<Record<string, Record<string, unknown>>>,
): { settings: LanguageImageSettings } | { refused: string } {
  if (size === undefined) {
    const imageSize = ownImageSize(own) ?? "1K";
    if (!model.sizeTiers.some((t) => t.tier === imageSize))
      return {
        refused: `its providerOptions ask for image size ${imageSize}, which the model does not take (it takes ${model.sizeTiers.map((t) => t.tier).join(", ")})`,
      };
    return { settings: { imageSize, maxOutputTokens: model.maxOutputTokens } };
  }
  const lowest = (w: number, h: number) => `${w / gcd(w, h)}:${h / gcd(w, h)}`;
  const [w, h] = size.split("x").map(Number) as [number, number];
  // Compared in lowest terms, sent as the model names it (21:9 is 7:3).
  const aspectRatio = model.aspectRatios.find((r) => {
    const [rw, rh] = r.split(":").map(Number) as [number, number];
    return lowest(rw, rh) === lowest(w, h);
  });
  if (aspectRatio === undefined)
    return {
      refused: `its size ${size} is aspect ratio ${lowest(w, h)}, which the model does not take (it takes ${model.aspectRatios.join(", ")})`,
    };
  const tier = model.sizeTiers.find((t) => w * h <= t.edgePx * t.edgePx);
  if (tier === undefined) {
    const largest = model.sizeTiers[model.sizeTiers.length - 1];
    return {
      refused: `its size ${size} is larger than the model's largest output, ${largest?.tier} (${largest?.edgePx}x${largest?.edgePx} px in area)`,
    };
  }
  return {
    settings: { aspectRatio, imageSize: tier.tier, maxOutputTokens: model.maxOutputTokens },
  };
}

/**
 * The most one call can cost at the listed prices: each prompt byte as one input token, each
 * reference as the model's per-image maximum, the output image at its tier's price, and the thinking cap at the output price.
 */
export function imageForecastUsd(
  model: ImageModel,
  sent: { promptBytes: number; references: number; imageSize?: string },
): number {
  const tier =
    model.sizeTiers.find((t) => t.tier === (sent.imageSize ?? "1K")) ?? model.sizeTiers[0];
  const inputTokens = sent.promptBytes + sent.references * model.imageInputTokens;
  return (
    (inputTokens * model.inputUsdPerMillion + model.maxOutputTokens * model.outputUsdPerMillion) /
      1e6 +
    (tier?.usd ?? 0)
  );
}
