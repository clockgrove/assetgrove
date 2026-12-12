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
  /**
   * The thinking and text tokens the forecast prices at the output price, when the model can think
   * past `maxOutputTokens` (#869, #1000). Absent, the forecast prices `maxOutputTokens`.
   */
  forecastOutputTokens?: number;
  /**
   * The model draws a transparent background, an RGBA PNG, when its `responseFormat` image entry
   * asks `background: "transparent"` (#1013's probe, `bench/nb3-transparency/`). Only a model on
   * the Interactions API (`INTERACTIONS_IMAGE_MODELS`) takes that entry.
   */
  transparentBackground?: true;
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

/**
 * The Gemini image models the gateway serves on Google's Interactions API, which takes the output's
 * shape as a `responseFormat` image entry; the others take `imageConfig` and ignore that entry.
 */
export const INTERACTIONS_IMAGE_MODELS: ReadonlySet<string> = new Set([
  "google/gemini-nano-banana-3",
]);

/**
 * The Gemini image models that take a mask (#1014): one opaque base image and one binary mask of its
 * size per turn. Measured through the gateway on Nano Banana 3 (`bench/nb3-mask/`).
 */
export const MASKED_IMAGE_MODELS: ReadonlySet<string> = new Set(["google/gemini-nano-banana-3"]);

/**
 * The label a masked edit on such a model sends before the mask (#1014, the wording
 * `bench/nb3-mask/` measured): one more text part, so the call's recorded prompt and its forecast
 * carry it too.
 */
export const MASK_LABEL =
  "The next image is a binary mask the size of the first image, the one to edit: white marks the only area you may change; everything black must stay exactly as it is in the first image. Return the whole edited image at the first image's framing.";

/** Whether an image call on `model` sends its mask, with `MASK_LABEL`: a mask and an image to edit. */
export function sendsMask(model: string, references: number, mask: boolean): boolean {
  return mask && references > 0 && MASKED_IMAGE_MODELS.has(model);
}

/**
 * A setting a route's own `providerOptions.google` image entry asks for (#862): from the form the
 * model reads first, else from the other form, which the call moves into the model's form.
 */
function ownImageOption(
  modelId: string,
  own: Readonly<Record<string, Record<string, unknown>>> | undefined,
  key: "imageSize" | "aspectRatio",
) {
  const google = own?.["google"];
  const config = google?.["imageConfig"] as Record<string, unknown> | undefined;
  const format = Array.isArray(google?.["responseFormat"]) ? google["responseFormat"] : [];
  const image = format.find(
    (f): f is Record<string, unknown> =>
      f !== null && typeof f === "object" && (f as { type?: unknown }).type === "image",
  );
  const value = INTERACTIONS_IMAGE_MODELS.has(modelId)
    ? (image?.[key] ?? config?.[key])
    : (config?.[key] ?? image?.[key]);
  return value === undefined ? undefined : String(value);
}

const lowest = (w: number, h: number) => `${w / gcd(w, h)}:${h / gcd(w, h)}`;

/** The model's name for the ratio `w:h`, compared in lowest terms (21:9 is 7:3), if it takes it. */
function modelRatio(model: ImageModel, w: number, h: number) {
  return model.aspectRatios.find((r) => {
    const [rw, rh] = r.split(":").map(Number) as [number, number];
    return lowest(rw, rh) === lowest(w, h);
  });
}

/** The model's ratio nearest `w:h` (by the log of the ratio), so an edit keeps its input's shape. */
function nearestRatio(model: ImageModel, w: number, h: number): string | undefined {
  const distance = (r: string) => {
    const [rw, rh] = r.split(":").map(Number) as [number, number];
    return Math.abs(Math.log(rw / rh) - Math.log(w / h));
  };
  return [...model.aspectRatios].sort((a, b) => distance(a) - distance(b))[0];
}

/** A `W:H` ratio of two positive whole numbers, or undefined for anything else. */
function parseRatio(ratio: string): [number, number] | undefined {
  const m = /^\s*(\d+)\s*:\s*(\d+)\s*$/.exec(ratio);
  const [w, h] = [Number(m?.[1]), Number(m?.[2])];
  return m !== null && w > 0 && h > 0 ? [w, h] : undefined;
}

/**
 * The settings a route's `size` (`WxH` in px) is sent as: its ratio in lowest terms and the smallest
 * size tier whose area holds it. Without a size, the ratio and tier the route's own
 * `providerOptions` ask for, the ratio else the model's nearest to `inputShape` (the image an edit
 * changes) else 1:1, and the tier else 1K: both are always sent (#915),
 * so the call is forecast at the tier it gets and never shaped by the model's own default. Returns the reason when the model does not take that ratio or that tier.
 */
export function languageImageSettings(
  modelId: string,
  model: ImageModel,
  size: string | undefined,
  own?: Readonly<Record<string, Record<string, unknown>>>,
  inputShape?: { width: number; height: number },
): { settings: LanguageImageSettings } | { refused: string } {
  if (size === undefined) {
    const imageSize = ownImageOption(modelId, own, "imageSize") ?? "1K";
    if (!model.sizeTiers.some((t) => t.tier === imageSize))
      return {
        refused: `its providerOptions ask for image size ${imageSize}, which the model does not take (it takes ${model.sizeTiers.map((t) => t.tier).join(", ")})`,
      };
    // A ratio the route's own options ask for is checked and sent in the model's own form, as a
    // `size`'s is: left in the other form, the model ignores it.
    const ownRatio = ownImageOption(modelId, own, "aspectRatio");
    const parsed = ownRatio === undefined ? undefined : parseRatio(ownRatio);
    // Neither asks one: the edited image's nearest ratio, else 1:1, is sent rather than left to
    // the model's own default (#915).
    const aspectRatio =
      ownRatio === undefined
        ? inputShape !== undefined
          ? nearestRatio(model, inputShape.width, inputShape.height)
          : modelRatio(model, 1, 1)
        : parsed === undefined
          ? undefined
          : modelRatio(model, ...parsed);
    if (ownRatio !== undefined && aspectRatio === undefined)
      return {
        refused: `its providerOptions ask for aspect ratio ${ownRatio}, which the model does not take (it takes ${model.aspectRatios.join(", ")})`,
      };
    return {
      settings: {
        ...(aspectRatio !== undefined && { aspectRatio }),
        imageSize,
        maxOutputTokens: model.maxOutputTokens,
      },
    };
  }
  const [w, h] = size.split("x").map(Number) as [number, number];
  // Compared in lowest terms, sent as the model names it (21:9 is 7:3).
  const aspectRatio = modelRatio(model, w, h);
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
 * reference as the model's per-image maximum, the output image at its tier's price, and the
 * thinking at the output price, at `forecastOutputTokens` else the thinking cap.
 */
export function imageForecastUsd(
  model: ImageModel,
  sent: { promptBytes: number; references: number; imageSize?: string },
): number {
  const tier =
    model.sizeTiers.find((t) => t.tier === (sent.imageSize ?? "1K")) ?? model.sizeTiers[0];
  const inputTokens = sent.promptBytes + sent.references * model.imageInputTokens;
  return (
    (inputTokens * model.inputUsdPerMillion +
      (model.forecastOutputTokens ?? model.maxOutputTokens) * model.outputUsdPerMillion) /
      1e6 +
    (tier?.usd ?? 0)
  );
}
