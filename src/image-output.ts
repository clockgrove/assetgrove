/**
 * What an image call asks of its output and what came back. Every image route states each
 * output-shaping option its model takes, or names in `Route.unstatedOutput` the ones it cannot and
 * why. After each call the asked settings are compared with the returned image (its pixel size,
 * transparency and format) and with the provider's own report where it gives one; both go into the
 * call's provenance, and a mismatch fails the deterministic `output-settings` check.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { ProviderError } from "./errors.ts";
import type { ImageInput, ReportedImageSettings } from "./gateway/provider.ts";
import { decodeImage } from "./image/raster.ts";
import type { ImageModel, LanguageImageSettings } from "./image-model.ts";
import { INTERACTIONS_IMAGE_MODELS } from "./image-model.ts";
import { isOpenAIImage } from "./openai-image.ts";
import type { Route } from "./routes.ts";

/** The check a mismatch fails, on the candidate the call made. */
export const OUTPUT_SETTINGS_CHECK = "output-settings";

/**
 * The output-shaping options an image route states where its model takes them: `size` covers a
 * pixel size, or an aspect ratio and size tier.
 */
export const OUTPUT_OPTIONS = ["size", "quality", "background", "outputFormat"] as const;
export type OutputOption = (typeof OUTPUT_OPTIONS)[number];

/** What an image call asked of its output. */
export interface RequestedOutput {
  /** `<width>x<height>` in pixels, sent to an images-API model. */
  size?: string;
  /** A language-served model's ratio and size tier (src/image-model.ts). */
  aspectRatio?: string;
  imageSize?: string;
  quality?: string;
  complexity?: string;
  background?: string;
  outputFormat?: string;
  /** The thinking level the call asks of its model, checked as its size is. */
  thinkingLevel?: string;
}

/** The returned image as Assetgrove reads it. */
export interface ReturnedImage {
  /** `<width>x<height>` in pixels; absent when the image could not be decoded. */
  size?: string;
  /** Whether any pixel has alpha below 255; absent when the image could not be decoded. */
  transparent?: boolean;
  /** The format its media type names (`png`, `jpeg`, `webp`), else the media type itself. */
  outputFormat: string;
}

/** One setting that came back different from what was asked. */
export interface OutputMismatch {
  setting: string;
  asked: string;
  returned: string;
  /** `reported`: the provider's own report; `image`: the returned file. */
  source: "reported" | "image";
}

/** An image call's output settings as its provenance records them. */
export interface OutputRecord {
  requested: RequestedOutput;
  /** What the provider reports it made, when it reports anything. */
  reported?: ReportedImageSettings;
  returned: ReturnedImage;
  /** Absent when everything compared agrees. */
  mismatches?: OutputMismatch[];
}

/** The `background` a route's Gemini `responseFormat` image entry asks, if any. */
function responseFormatBackground(route: Pick<Route, "providerOptions">): string | undefined {
  const formats = route.providerOptions?.["google"]?.["responseFormat"];
  if (!Array.isArray(formats)) return undefined;
  for (const f of formats as unknown[]) {
    const entry = f as Record<string, unknown> | null;
    if (entry?.["type"] === "image" && typeof entry["background"] === "string")
      return entry["background"];
  }
  return undefined;
}

/**
 * The route as a cut-out request sends it: on a route with `nativeAlpha` whose model draws a
 * transparent background, ask for it in the provider’s own options;
 * undefined on any other route, which asks as it always did.
 */
export function nativeAlphaRoute(route: Route): Route | undefined {
  if (route.nativeAlpha !== true) return undefined;
  if (isOpenAIImage(route.model) && route.imagePricing !== undefined) {
    const own = route.providerOptions;
    return {
      ...route,
      providerOptions: { ...own, openai: { ...own?.["openai"], background: "transparent" } },
    };
  }
  if (route.imageModel?.transparentBackground !== true) return undefined;
  if (!INTERACTIONS_IMAGE_MODELS.has(route.model)) return undefined;
  const own = route.providerOptions ?? {};
  const google = own["google"] ?? {};
  const formats = Array.isArray(google["responseFormat"]) ? google["responseFormat"] : [];
  const isImage = (f: unknown) => (f as { type?: unknown } | null)?.type === "image";
  const image = formats.find(isImage) as Record<string, unknown> | undefined;
  const responseFormat = [
    ...formats.filter((f) => !isImage(f)),
    { ...image, type: "image", background: "transparent" },
  ];
  return { ...route, providerOptions: { ...own, google: { ...google, responseFormat } } };
}

/**
 * The thinking level a route asks of its model, `providerOptions.google.thinkingConfig.thinkingLevel`
 *; absent when it asks none.
 */
export function thinkingLevelOf(route: {
  providerOptions?: Record<string, Record<string, unknown>>;
}): string | undefined {
  const config = route.providerOptions?.["google"]?.["thinkingConfig"];
  const level =
    typeof config === "object" && config !== null
      ? (config as Record<string, unknown>)["thinkingLevel"]
      : undefined;
  return typeof level === "string" ? level : undefined;
}

/**
 * The settings an image call sends that shape its output: a language-served model's ratio and tier
 * (and PNG on the Interactions API, which `src/gateway/vercel.ts` always asks for, with the
 * `background` its `responseFormat` image entry names, unless the route states it sends no output
 * format, as OpenRouter's does), else the route's size and each `quality`,
 * `background` and `outputFormat` its provider options name for any vendor; on either, the
 * thinking level its options ask (`thinkingLevelOf`).
 */
export function requestedOutput(
  route: {
    model: string;
    size?: string;
    providerOptions?: Record<string, Record<string, unknown>>;
    unstatedOutput?: Partial<Record<string, string>>;
  },
  languageImage?: LanguageImageSettings,
): RequestedOutput {
  const thinkingLevel = thinkingLevelOf(route);
  const thinking = thinkingLevel === undefined ? {} : { thinkingLevel };
  if (languageImage !== undefined) {
    const background = INTERACTIONS_IMAGE_MODELS.has(route.model)
      ? responseFormatBackground(route)
      : undefined;
    return {
      ...(languageImage.aspectRatio !== undefined && { aspectRatio: languageImage.aspectRatio }),
      ...(languageImage.imageSize !== undefined && { imageSize: languageImage.imageSize }),
      ...(INTERACTIONS_IMAGE_MODELS.has(route.model) &&
        route.unstatedOutput?.["outputFormat"] === undefined && { outputFormat: "png" }),
      ...(background !== undefined && { background }),
      ...thinking,
    };
  }
  const asked: RequestedOutput = {
    ...(route.size !== undefined && { size: route.size }),
    ...thinking,
  };
  for (const options of Object.values(route.providerOptions ?? {}))
    for (const key of ["quality", "background", "outputFormat"] as const) {
      const value =
        options?.[key] ?? (key === "outputFormat" ? options?.["output_format"] : undefined);
      if (typeof value === "string" && asked[key] === undefined) asked[key] = value;
    }
  const complexity = route.providerOptions?.["openai"]?.["complexity"];
  if (typeof complexity === "string") asked.complexity = complexity;
  return asked;
}

const FORMATS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/jpg": "jpeg",
  "image/webp": "webp",
  "image/gif": "gif",
};

const format = (value: string) => {
  const v = value.toLowerCase();
  return v === "jpg" ? "jpeg" : v;
};

/** The returned image's pixel size, transparency and format. */
export function returnedImage(image: ImageInput): ReturnedImage {
  const outputFormat = FORMATS[image.mediaType.toLowerCase()] ?? image.mediaType;
  try {
    const raster = decodeImage(image.bytes);
    let transparent = false;
    for (let i = 3; i < raster.data.length; i += 4)
      if ((raster.data[i] as number) < 255) {
        transparent = true;
        break;
      }
    return { size: `${raster.width}x${raster.height}`, transparent, outputFormat };
  } catch {
    // A format the decoder does not read (WebP): only its format is compared.
    return { outputFormat };
  }
}

/** A language-served model's returned ratio may differ by this share (1264x848 for 3:2). */
const RATIO_TOLERANCE = 0.03;

export function matchesRatio(width: number, height: number, expected: number): boolean {
  return Math.abs(width / height / expected - 1) <= RATIO_TOLERANCE;
}

export function matchesAspectRatio(width: number, height: number, ratio: string): boolean {
  const [rw, rh] = ratio.split(":").map(Number) as [number, number];
  return matchesRatio(width, height, rw / rh);
}

/** A language-served model's returned area, as a share of its tier's edge squared. */
const TIER_AREA = { min: 0.75, max: 1.35 } as const;

/** Lower bounds for each side across every image accepted by compareOutput. */
export function minimumImageSize(model: ImageModel, settings: LanguageImageSettings) {
  const tier = model.sizeTiers.find((t) => t.tier === settings.imageSize);
  if (!tier || !settings.aspectRatio) return;
  const [w, h] = settings.aspectRatio.split(":").map(Number) as [number, number];
  const area = tier.edgePx ** 2 * TIER_AREA.min;
  const ratio = w / h;
  const width = Math.ceil(Math.sqrt(area * ratio * (1 - RATIO_TOLERANCE)));
  const height = Math.ceil(Math.sqrt(area / (ratio * (1 + RATIO_TOLERANCE))));
  return `${width}x${height}`;
}

const pixels = (size: string) => size.split("x").map(Number) as [number, number];

/** Every asked setting the returned image or the provider's report contradicts. */
export function compareOutput(
  requested: RequestedOutput,
  reported: ReportedImageSettings | undefined,
  returned: ReturnedImage,
  imageModel?: ImageModel,
): OutputMismatch[] {
  const found: OutputMismatch[] = [];
  const differ = (setting: string, asked: string, got: string, source: OutputMismatch["source"]) =>
    found.push({ setting, asked, returned: got, source });
  if (requested.size !== undefined) {
    if (reported?.size !== undefined && reported.size !== requested.size)
      differ("size", requested.size, reported.size, "reported");
    if (returned.size !== undefined && returned.size !== requested.size)
      differ("size", requested.size, returned.size, "image");
  }
  if (returned.size !== undefined && requested.aspectRatio !== undefined) {
    const [w, h] = pixels(returned.size);
    if (!matchesAspectRatio(w, h, requested.aspectRatio))
      differ("aspectRatio", requested.aspectRatio, returned.size, "image");
  }
  if (returned.size !== undefined && requested.imageSize !== undefined && imageModel) {
    const tier = imageModel.sizeTiers.find((t) => t.tier === requested.imageSize);
    const [w, h] = pixels(returned.size);
    const share = tier === undefined ? 1 : (w * h) / (tier.edgePx * tier.edgePx);
    if (share < TIER_AREA.min || share > TIER_AREA.max)
      differ("imageSize", requested.imageSize, returned.size, "image");
  }
  for (const key of ["quality", "background", "outputFormat", "thinkingLevel"] as const) {
    const asked = requested[key];
    const got = reported?.[key];
    if (asked !== undefined && got !== undefined && format(asked) !== format(got))
      differ(key, asked, got, "reported");
  }
  if (requested.background !== undefined && returned.transparent !== undefined) {
    const got = returned.transparent ? "transparent" : "opaque";
    if (
      (requested.background === "opaque" || requested.background === "transparent") &&
      requested.background !== got
    )
      differ("background", requested.background, got, "image");
  }
  if (
    requested.outputFormat !== undefined &&
    format(requested.outputFormat) !== returned.outputFormat
  )
    differ("outputFormat", requested.outputFormat, returned.outputFormat, "image");
  return found;
}

/** The mismatches in words: each setting with the asked and the returned value. */
export function describeMismatches(mismatches: readonly OutputMismatch[]): string {
  return mismatches
    .map(
      (m) =>
        `${m.setting} asked ${m.asked}, ${m.source === "reported" ? "provider reported" : "image is"} ${m.returned}`,
    )
    .join("; ");
}

/**
 * An image call whose output differs from what it asked, refused where its flow has no
 * candidate check to fail. The call is recorded and settled first: its cost and provenance stay.
 */
export class OutputSettingsError extends ProviderError {
  readonly check = OUTPUT_SETTINGS_CHECK;
  readonly mismatches: readonly OutputMismatch[];
  constructor(operation: string, route: string, mismatches: readonly OutputMismatch[]) {
    super(
      `${OUTPUT_SETTINGS_CHECK} failed: the ${operation} call on route ${route} returned other settings than it asked: ${describeMismatches(mismatches)}`,
    );
    this.name = "OutputSettingsError";
    this.mismatches = mismatches;
  }
}

const checking = new AsyncLocalStorage<OutputMismatch[]>();

/**
 * Runs `fn` with its image calls' mismatches collected rather than thrown, for a flow that fails
 * the `output-settings` check on the candidate instead (`outputSettingsReason`).
 */
export async function collectOutputMismatches<T>(
  fn: () => Promise<T>,
): Promise<{ value: T; mismatches: OutputMismatch[] }> {
  const mismatches: OutputMismatch[] = [];
  const value = await checking.run(mismatches, fn);
  return { value, mismatches };
}

/** A call's mismatches: kept for the enclosing `collectOutputMismatches`, else refused. */
export function raiseOutputMismatches(
  operation: string,
  route: string,
  mismatches: readonly OutputMismatch[],
): void {
  if (mismatches.length === 0) return;
  const sink = checking.getStore();
  if (sink === undefined) throw new OutputSettingsError(operation, route, mismatches);
  sink.push(...mismatches);
}

/** The failed `output-settings` reason of a candidate whose calls returned other settings. */
export function outputSettingsReason(mismatches: readonly OutputMismatch[]):
  | {
      check: typeof OUTPUT_SETTINGS_CHECK;
      passed: false;
      reason: string;
      source: "deterministic";
    }
  | undefined {
  if (mismatches.length === 0) return undefined;
  return {
    check: OUTPUT_SETTINGS_CHECK,
    passed: false,
    reason: `the provider returned other settings than asked: ${describeMismatches(mismatches)}`,
    source: "deterministic",
  };
}

/**
 * An images-API model's token prices: what one call can cost from its prompt, its references,
 * its size and its quality. Output tokens grow with the image's area.
 */
export interface ImagePricing {
  textInputUsdPerMillion: number;
  imageInputUsdPerMillion: number;
  outputUsdPerMillion: number;
  /** The most input tokens one reference image counts as. */
  referenceTokens: number;
  /** The most reference images one call takes; a route's plan estimate sends this many. */
  maxReferences: number;
  /** Output tokens per 1024x1024 of area, by quality; unknown qualities reserve the maximum. */
  outputTokens: { low: number; medium: number; high: number; xhigh?: number; max?: number };
  /** The area, in units of 1024x1024, forecast for a call that sends no size. */
  unsizedArea: number;
}

/**
 * The most one call can cost: each prompt byte as one text token, each reference at its most
 * tokens, and the output at its quality's tokens for its area (maximum when unstated or `auto`).
 */
export function imagePricingForecastUsd(
  pricing: ImagePricing,
  sent: { promptBytes: number; references: number; size?: string; quality?: string },
): number {
  const area =
    sent.size === undefined
      ? pricing.unsizedArea
      : pixels(sent.size).reduce((a, b) => a * b, 1) / (1024 * 1024);
  const quality = sent.quality as keyof ImagePricing["outputTokens"] | undefined;
  const perArea =
    (quality !== undefined && Object.hasOwn(pricing.outputTokens, quality)
      ? pricing.outputTokens[quality]
      : undefined) ??
    pricing.outputTokens.max ??
    pricing.outputTokens.high;
  return (
    (sent.promptBytes * pricing.textInputUsdPerMillion +
      sent.references * pricing.referenceTokens * pricing.imageInputUsdPerMillion +
      Math.ceil(perArea * area) * pricing.outputUsdPerMillion) /
    1e6
  );
}
