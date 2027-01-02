import { museVideo } from "./muse-video.ts";
import {
  type AudioDuration,
  ELEVEN_SOUND,
  LYRIA_4,
  SEED_AUDIO,
  STABLE_AUDIO_25,
  STABLE_AUDIO_30,
} from "./audio/duration.ts";
import { TRIPO_GAME, TRIPO_STANDARD, TRIPO_GAME_LIMIT, TRIPO_RIG } from "./gateway/tripo-models.ts";
import type { ModelDeclarations } from "./model-declarations.ts";
/**
 * Model routes (design section 12): which provider and model serve each operation. Routes come
 * only from the developer settings: `settings.routes[op]` over `settings.roles[role]` over the
 * configured adapters' `defaultRoutes`. Grants and terms belong to the (provider, model) pair.
 */
import { z } from "zod";
import { SettingsError } from "./env.ts";
import {
  IMAGE_PLAN_PROMPT_BYTES,
  imageForecastUsd,
  INTERACTIONS_IMAGE_MODELS,
  languageImageSettings,
  ownImageOption,
  nearestRatio,
} from "./image-model.ts";
import { directedModel, stock } from "./speech.ts";
import type { AudioKind } from "./audio/profile.ts";
import type { ImageModel } from "./image-model.ts";
import {
  acceptsComplexity,
  DEFAULT_OPENAI_IMAGE,
  isOpenAIImage,
  OPENAI_IMAGE_OUTPUT,
  OPENAI_IMAGE_PRICES,
} from "./openai-image.ts";
import { imagePricingForecastUsd } from "./image-output.ts";
import type { ImagePricing, OutputOption } from "./image-output.ts";
import type { Settings } from "./settings.ts";
import type { OutputGrant, Size } from "./types.ts";

const STILL_OPERATION = "still";
export const IDENTITY_CAST_OPERATION = "identity-cast";
export const LOOKDEV_OPERATION = "lookdev";
/** The most references a look-dev restyle call sends beside its flat render. */
export const LOOKDEV_REFERENCES = 3;
export const LOOKDEV_LOCATE_OPERATION = "lookdev-locate";
export const LOOKDEV_GROOM_OPERATION = "lookdev-groom";
export const LOOKDEV_MARKINGS_OPERATION = "lookdev-markings";
export const IDENTITY_CHECK_OPERATION = "identity-check";
/** The prompt policy's model check: one Boolean decision on a request's prompt text. */
export const PROMPT_POLICY_OPERATION = "prompt-policy";
/** The brief policy's model check: Boolean decisions on whether text departs from the style bible. */
export const BRIEF_POLICY_OPERATION = "brief-policy";
/**
 * Which view an image of a subject shows: one typed choice decision per image, on a 3D request's
 * reference (src/model3d/views.ts) or a turnaround's photo (src/turnaround-photos.ts).
 */
export const REFERENCE_VIEW_OPERATION = "reference-view";
/** Which way a generated 3D model faces: one typed choice decision per candidate. */
export const MODEL3D_FACING_OPERATION = "model3d-facing";
/** Whether a look-dev identity marking is kept: one typed choice decision per marking and render. */
export const LOOKDEV_MARKING_OPERATION = "lookdev-marking";
/**
 * Whether a library asset made under another style bible version should be redone: one Boolean
 * decision per asset and version pair, made only by `library judge-stale` (src/library/stale.ts).
 */
export const STALENESS_OPERATION = "bible-staleness";
/**
 * Which motion template describes an animation family: one typed choice decision per
 * family with no declared template and no template of its exact name, text only.
 */
export const MOTION_TEMPLATE_OPERATION = "motion-template";
/**
 * Whether stage's background removal cut part of the subject away or left background attached
 *: one Boolean decision per still or sprite-strip candidate, shown the source image and the
 * cut-out over a contrasting colour.
 */
export const CUTOUT_OPERATION = "cutout";
/**
 * Where a landmark of a still's composition reference lies in a candidate: two Score
 * decisions per landmark (across, then down), shown the candidate the image model returned.
 */
export const LANDMARK_OPERATION = "landmark";
/**
 * Which side of the character a one-sided feature (a sword hand, an eye patch) is on in a
 * candidate direction: one choice decision per sided feature of the identity lock and per
 * filled facing, shown the approved turnaround and the candidate frame.
 */
export const HANDEDNESS_OPERATION = "handedness";
/**
 * What an ambiguous blob on a contact sheet is: a figure, part of the figure next to it, a
 * label or a speck. One choice decision per blob the slicer cannot tell by area, at sheet import.
 */
export const SHEET_BLOB_OPERATION = "sheet-blob";
/**
 * Whether a planned run's candidate violates the constitution or asset spec: one Boolean
 * decision per candidate, shown the candidate and the references.
 */
export const STYLE_VERDICT_OPERATION = "style-verdict";
/**
 * Which allowed mood (or enumerated adjustment value) is closest to the one a brief requested
 *: a typed choice, at most once per field per plan, only when the request is out of bounds.
 */
export const BRIEF_CLAMP_OPERATION = "brief-clamp";
/**
 * Whether an asset is part of the game's user interface: one Boolean decision per plan,
 * asked only when DESIGN.md has colours and the brief does not declare `ui`.
 */
export const UI_ASSET_OPERATION = "ui-asset";
/**
 * Whether a material map flickers between two frames: one choice decision (same, follows
 * the pose, flickers) per channel and frame pair whose map the pixel comparison could not clear.
 */
export const MAP_FLICKER_OPERATION = "map-flicker";
/**
 * A turnaround sheet: the subject redrawn from its photos in the bible's look, on a model
 * that redraws from reference images rather than one that preserves the photo.
 */
export const TURNAROUND_OPERATION = "turnaround";
const TURNAROUND_SQUARE = "2048x2048";
/**
 * Whether each view of a turnaround candidate shows its subject alone: one typed choice
 * decision per candidate on its four views.
 */
export const TURNAROUND_SUBJECT_OPERATION = "turnaround-subject";
/**
 * Which library clip of a 3D clip route is a requested animation family: one choice
 * decision per family that is not exactly a library key, at most once per family per run, made
 * only on the provider-rig path.
 */
export const CLIP_MAP_OPERATION = "clip-map";
/**
 * Audio generation (docs/settings.md): the operation that holds each audio adapter's default
 * route. A kind's own audio operation (role `audio`) takes this default when it has none.
 */
export const AUDIO_OPERATION = "audio";
/** Image-to-video for animation cycles: the operation that holds the video default route. */
export const VIDEO_OPERATION = "video";

/** Stored verbatim in journals, approvals and grants. */
export function routeName(provider: string | undefined, operation: string, model: string): string {
  return `${provider}:${operation}:${model}`;
}

/** Each field can contain colons. Only a recorded call tells us where its provider ends. */
export function readCallRoute(call: unknown) {
  const { route, operation, model } = (call ?? {}) as {
    route?: unknown;
    operation?: unknown;
    model?: unknown;
  };
  if (typeof route !== "string") return undefined;
  if (typeof operation === "string" && typeof model === "string") {
    const suffix = routeName("", operation, model);
    if (route.length > suffix.length && route.endsWith(suffix))
      return { provider: route.slice(0, -suffix.length), model };
  }
  // Older cards and incomplete calls have only the route text.
  const [provider, , ...rest] = route.split(":");
  return { provider, model: rest.length ? rest.join(":") : undefined };
}

/** Calls in these roles read or plan work without making media. */
export const READING_ROLES: ReadonlySet<string> = new Set(["vision", "decisions", "planning"]);

/** A model route: which provider and model serve an operation, its per-call estimate and its terms. */
export interface Route {
  /** Smaller vision responses on the same route (planning and labels). */
  shortReadingUsd?: number;
  correctionUsd?: number;
  /** A stock generation route can choose another model for smaller meshes. */
  smallMesh?: { maxTriangles: number; model: string };
  /** The estimate buys one clip, even if a request batches several. */
  perClip?: boolean;
  /** Resolved from the adapter and stock model, never supplied by a spec. */
  speechGateway?: import("./make.ts").Route["gateway"] | "codex-sound";
  /** The settings id of the provider that serves it; set on every resolved route. */
  provider?: string;
  model: string;
  modelDeclarations?: ModelDeclarations;
  useLimits?: import("./use-limits.ts").UseLimit[];
  /** Upper estimate of one call's cost in USD; reserved against the cap before the call. */
  estimatedCostUsd: number;
  /**
   * The provider terms the output was made under, recorded in provenance. Absent on a route whose
   * provider or model was overridden without its own terms.
   */
  providerTerms?: string;
  /** The date (YYYY-MM-DD) the provider terms were read, beside `providerTerms`. */
  providerTermsAsOf?: string;
  /**
   * What the provider grants for this route's outputs on the plan it is called on, recorded on
   * every call. A call without one is refused at hand-off (exit 7 `license_refused`).
   */
  outputGrant?: OutputGrant;
  size?: string;
  /** Whether the model accepts a seed; only then is one sent and recorded. */
  supportsSeed?: boolean;
  /**
   * How many style reference images, the game's approved art, the route's model takes per call
   * beside the request's own references. Unset or 0: none, and the plan reports the route.
   */
  styleReferences?: number;
  /**
   * The vendor's training opt-out as the developer declared it in settings for this route, with
   * the date it was set; recorded on each call as declared by the developer.
   */
  trainingOptOut?: { optedOut: boolean; since: string };
  providerOptions?: Record<string, Record<string, unknown>>;
  /**
   * The route's provider options when they differ from the default route of the route's own
   * provider for the operation (its adapter's `defaultRoutes[operation]`); absent when they match
   * or the route has none. It enters the call key (src/runs/journal.ts) and the request digest
   * (jobs in src/runs/plan.ts), so a route on default options keeps today's keys.
   */
  keyedProviderOptions?: Record<string, Record<string, unknown>>;
  /**
   * 3D routes: the axis the provider's models face (`+z` when unset). Assetgrove turns each model
   * to the target profile's `model3d.forward`.
   */
  forward?: "+x" | "-x" | "+z" | "-z";
  /**
   * 3D clip routes: the provider's animation library, by gait then family: the library clip that
   * is retargeted for the family and whether the family loops. A family not listed has no close
   * library clip and is reported as missing.
   */
  library?: Record<string, Record<string, { clip: string; loop: boolean }>>;
  /** 3D rig routes: the provider's rig type for each gait (the gait itself when unlisted). */
  rigTypes?: Record<string, string>;
  /**
   * The route's settable fields (`ROUTE_FIELDS`) that differ from the default route of the route's
   * own provider for the operation; absent when none do. Like `keyedProviderOptions`, it enters
   * the call key and the request digest, so a route on default options keeps today's keys.
   */
  keyedRouteOptions?: RouteOptions;
  /**
   * The route model's token prices, set on a default route only: a call that caps its
   * output is forecast from what it sends and the most it can return (`visionForecastUsd`). Kept
   * by an override of the same provider and model, dropped by one that changes either.
   */
  tokenPricing?: TokenPricing;
  /**
   * An image model the provider serves as a language model (src/image-model.ts): its limits
   * and prices, set on an adapter's model route only. Kept by an override of the same provider and
   * model, dropped by one that changes either.
   */
  imageModel?: ImageModel;
  /** Exact-duration audio covered by the ChatGPT plan. */
  codexSound?: true;
  /** Output bounds alone, independent of kinds, seed support and mastering. */
  audioDuration?: AudioDuration;
  /**
   * An audio model's limits, set on an adapter's model route only: the kinds it makes and
   * the durations it takes, in seconds, inclusive. A kind outside them is refused at plan (exit 2
   * `route_unavailable`), a duration outside them at plan and at the call (exit 2 `invalid_input`),
   * both before any reservation. The model takes no seed, so a route setting `supportsSeed` is
   * refused. Kept by an override of the same provider and model, dropped by one that changes either.
   */
  audioModel?: AudioDuration & {
    kinds: readonly AudioKind[];
    /** Set where the model takes input audio: the length of file it accepts, in seconds. */
    inputAudio?: { minDurationS: number; maxDurationS: number };
  };
  /**
   * An images-API model's token prices (src/image-output.ts), set on an adapter's route only:
   * each call reserves its own worst case from what it sends, and the route's plan estimate is the
   * worst case at its size and quality. Kept by an override of the same provider and model,
   * dropped by one that changes either.
   */
  imagePricing?: ImagePricing;
  /**
   * The output-shaping options (`OUTPUT_OPTIONS`) an image route does not send, each with why: the
   * model does not take it, or Assetgrove must leave it to the input. Every other one the
   * model takes is stated in the route's `size` or `providerOptions`.
   */
  unstatedOutput?: Partial<Record<OutputOption, string>>;
  /**
   * A language-served image route of the edit role without a `size`: each call asks the
   * model's ratio nearest its first reference's, the image it edits, so an edit keeps its input's
   * shape; set by `resolveRoute`.
   */
  inputShaped?: boolean;
  /** An explicit developer size takes precedence even when equal to the default. */
  fixedSize?: boolean;
  /** Request transparency for cut-out stills, painted sheets, pieces and turnarounds on capable models. */
  nativeAlpha?: boolean;
}

/**
 * Whether `route` is forecast per call at its own size tier and references: Nano Banana 3,
 * `lookdev` and `turnaround`'s default. Any other language-served model keeps its route's bound.
 */
export function tierForecast(route: Pick<Route, "model" | "imageModel">): boolean {
  return (
    route.imageModel !== undefined &&
    (route.model === "google/gemini-nano-banana-3" || route.model === "google/nano-banana-3")
  );
}

/**
 * The most one image call on `route` can cost when its flow sends at most `references` images
 *: its `imagePricing` forecast at the plan's prompt allowance, its size and its quality;
 * on Nano Banana 3 its thinking forecast (`tierForecast`); else the route's estimate.
 */
export function imageCallEstimateUsd(route: Route, references: number): number {
  if (route.imageModel !== undefined && tierForecast(route)) {
    // A language-served route: its thinking forecast at its own size tier and references.
    const sent = languageImageSettings(
      route.model,
      route.imageModel,
      route.size,
      route.providerOptions,
    );
    if (!("settings" in sent)) return route.estimatedCostUsd;
    return imageForecastUsd(route.imageModel, {
      promptBytes: IMAGE_PLAN_PROMPT_BYTES,
      references: Math.min(references, route.imageModel.maxReferences),
      ...(sent.settings.imageSize !== undefined && { imageSize: sent.settings.imageSize }),
    });
  }
  if (route.imagePricing === undefined) return route.estimatedCostUsd;
  const quality = Object.values(route.providerOptions ?? {})
    .map((o) => o?.["quality"])
    .find((q): q is string => typeof q === "string");
  return imagePricingForecastUsd(route.imagePricing, {
    promptBytes: IMAGE_PLAN_PROMPT_BYTES,
    references: Math.min(references, route.imagePricing.maxReferences),
    ...(route.size !== undefined && { size: route.size }),
    ...(quality !== undefined && { quality }),
  });
}

/** An unsized scene keeps the returned pixels. Forecast its edits from the selected request. */
export function requestedImageShape(route: Route, fallback: Size): Size {
  if (route.imageModel) {
    const sent = languageImageSettings(
      route.model,
      route.imageModel,
      route.size,
      route.providerOptions,
    );
    if ("settings" in sent && sent.settings.aspectRatio) {
      const [width, height] = sent.settings.aspectRatio.split(":").map(Number) as [number, number];
      return { width, height };
    }
  } else if (route.size) {
    const [width, height] = route.size.split("x").map(Number);
    if (width && height) return { width, height };
  }
  return fallback;
}

/** Compose for the destination at the route's existing resolution tier. */
export function shapedImageRoute(route: Route, frame: Size | undefined): Route {
  if (!frame || !frame.width || !frame.height || route.fixedSize) return route;
  const { width, height } = frame;
  const model = route.imageModel;
  if (model) {
    if (ownImageOption(route.model, route.providerOptions, "aspectRatio") !== undefined)
      return route;
    const sent = languageImageSettings(route.model, model, route.size, route.providerOptions);
    if ("refused" in sent) return route;
    const tier = model.sizeTiers.find((t) => t.tier === sent.settings.imageSize);
    const ratio = nearestRatio(model, width, height);
    if (!tier || !ratio || ratio === sent.settings.aspectRatio) return route;
    const [w, h] = ratio.split(":").map(Number) as [number, number];
    const scale = Math.floor(tier.edgePx / Math.sqrt(w * h));
    return { ...route, size: `${w * scale}x${h * scale}` };
  }
  const sizes = { "3:2": "1536x1024", "1:1": "1024x1024", "2:3": "1024x1536" };
  if (!route.size || !Object.values(sizes).includes(route.size)) return route;
  const ratio = nearestRatio({ aspectRatios: Object.keys(sizes) }, width, height);
  const size = sizes[ratio as keyof typeof sizes];
  if (route.size === size) return route;
  const shaped = { ...route, size };
  if (route.imagePricing)
    shaped.estimatedCostUsd = Math.max(
      route.estimatedCostUsd,
      imageCallEstimateUsd(shaped, route.imagePricing.maxReferences),
    );
  return shaped;
}

/** A model's token prices, and the most input tokens one image counts as. */
export interface TokenPricing {
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  imageTokens: number;
  longContext?: { above: number; inputUsdPerMillion: number; outputUsdPerMillion: number };
}

/**
 * The most a vision call can cost on a route with token prices: each byte of its prompt
 * counted as one input token (a prompt is never more tokens than bytes), each image as the model's
 * per-image maximum, and its output at its cap. Undefined on a route without token prices, whose
 * flat `estimatedCostUsd` stands.
 */
export function visionForecastUsd(
  route: Route,
  sent: { promptBytes: number; images: number; maxOutputTokens: number },
): number | undefined {
  const prices = route.tokenPricing;
  if (prices === undefined) return undefined;
  const input = sent.promptBytes + sent.images * prices.imageTokens;
  return tokenCostUsd(prices, input, sent.maxOutputTokens);
}

export function tokenCostUsd(prices: TokenPricing, input: number, output: number) {
  const rates =
    prices.longContext && input > prices.longContext.above ? prices.longContext : prices;
  return (input * rates.inputUsdPerMillion + output * rates.outputUsdPerMillion) / 1e6;
}

/**
 * The route fields a settings route or role may set beside its provider, model, grant, terms,
 * estimate and provider options, each validated here: the settings' route schema takes
 * this schema's fields.
 */
export const routeOptionsFieldsSchema = z.strictObject({
  /** Image routes: the size asked for, `<width>x<height>` in pixels. */
  size: z
    .string()
    .regex(/^[1-9]\d*x[1-9]\d*$/, "must be <width>x<height> in pixels, such as 1024x1024")
    .optional(),
  /** Whether the model accepts a seed; only then is one sent and recorded. */
  supportsSeed: z.boolean().optional(),
  /** How many style reference images the route's model takes per call. */
  styleReferences: z.number().int().min(0).max(16).optional(),
  /** 3D routes: the axis the provider's models face. */
  forward: z.enum(["+x", "-x", "+z", "-z"]).optional(),
  /** 3D clip routes: the provider's animation library, by gait then family. */
  library: z
    .record(
      z.string().min(1),
      z.record(z.string().min(1), z.strictObject({ clip: z.string().min(1), loop: z.boolean() })),
    )
    .optional(),
  /** 3D rig routes: the provider's rig type for each gait. */
  rigTypes: z.record(z.string().min(1), z.string().min(1)).optional(),
  /** Ask for transparency on cut-out image calls when the model supports it. */
  nativeAlpha: z.boolean().optional(),
});

/** The route fields a settings route or role may set (`routeOptionsFieldsSchema`). */
export const ROUTE_FIELDS = [
  "size",
  "supportsSeed",
  "styleReferences",
  "forward",
  "library",
  "rigTypes",
  "nativeAlpha",
] as const;

/** The settable route fields of a route. */
export type RouteOptions = Partial<Pick<Route, (typeof ROUTE_FIELDS)[number]>>;

export interface Routes {
  /** Text-and-reference stills and key poses. */
  still: Route;
  /** Reference-guided edits: each animation frame is an edit of the key pose. */
  edit: Route;
  /** Vision QA, and the grouping proposal of an imported sheet. */
  vision: Route;
  /** A whole animation cycle as one contact sheet. */
  sheet: Route;
  /** Identity scoring: a typed decision model compares a candidate with an identity record. */
  identity: Route;
  /** Identity-flicker judgement between consecutive animation frames. */
  flicker: Route;
  /** Whether a see-through area inside an animation frame's outline is a hole or an opening. */
  holes: Route;
  "fix-scale": Route;
  /** Image-to-3D: a textured character model from the approved turnaround. */
  model3d: Route;
  /** The provider's auto-rig for the spec's gait. */
  rig3d: Route;
  /** Library clips retargeted onto the rig, one per requested family, in one call. */
  clips3d: Route;
  [operation: string]: Route;
}

/**
 * Tripo on paid credits: the account owns its outputs, so they ship under the target's licence
 * (the account owns them). Credits are about $0.01 each.
 */
const tripoGrant = {
  license: "LicenseRef-tripo-paid",
  plan: "paid",
  commercial: true,
  relabel: true,
};
const tripoTerms = "Tripo API Terms of Service, paid credits (as of 2026-11-10)";
const tripoTermsAsOf = "2026-11-10";

const googleGrant: OutputGrant = {
  license: "LicenseRef-google-api",
  plan: "api",
  commercial: true,
  relabel: true,
};
const googleTerms =
  "Google Gemini API Additional Terms of Service, via Vercel AI Gateway (as of 2026-11-07)";
const googleTermsAsOf = "2026-11-07";

/**
 * Stability's terms for Stable Audio, (docs/settings.md, "Audio routes"). Stability
 * assigns its rights in output, so the target may declare its own licence.
 */
const stabilityAudioGrant: OutputGrant = {
  license: "LicenseRef-stability-api",
  plan: "api",
  commercial: true,
  relabel: true,
};
const stabilityAudioTerms =
  "Stability AI API Terms of Service (as of 2026-11-18): Stability assigns its rights in output to you; commercial use allowed. Training on inputs and outputs is on by default, with an opt-out. Its watermark, content credentials and other AI markings may not be removed, and output may not be presented as human-made.";
const stabilityAudioTermsAsOf = "2026-11-18";
/** Stability's published price: 8 credits a successful generation at $0.01 a credit. */
const STABLE_AUDIO_USD = 0.08;

/** Stable Audio 2.5: direct and synchronous, 1 to 190 s, with a seed. Serves every audio kind. */
const stableAudio25Route: Route = {
  model: "stable-audio-2.5",
  estimatedCostUsd: STABLE_AUDIO_USD,
  supportsSeed: true,
  outputGrant: stabilityAudioGrant,
  providerTerms: stabilityAudioTerms,
  providerTermsAsOf: stabilityAudioTermsAsOf,
};

/**
 * The Stability adapter's routes by model beyond its default: Stable Audio 3.0, asynchronous with a
 * job id, up to 380 s, results kept 24 h; for ambience and music. A settings route naming the
 * Stability provider and this model takes its terms, grant and estimate.
 */
export const STABILITY_MODEL_ROUTES: Readonly<Record<string, Route>> = {
  "stable-audio-3.0": {
    model: "stable-audio-3.0",
    audioDuration: STABLE_AUDIO_30,
    estimatedCostUsd: STABLE_AUDIO_USD,
    supportsSeed: true,
    outputGrant: stabilityAudioGrant,
    providerTerms: stabilityAudioTerms,
    providerTermsAsOf: stabilityAudioTermsAsOf,
  },
};

/** Google's grant and terms for Gemini image output through the gateway. */
const geminiImageRoute = (model: string, imageModel: ImageModel): Route => ({
  model,
  estimatedCostUsd: imageForecastUsd(imageModel, {
    promptBytes: IMAGE_PLAN_PROMPT_BYTES,
    references: imageModel.maxReferences,
  }),
  supportsSeed: false,
  imageModel,
  // Ratio and tier are always sent (`languageImageSettings`); PNG is asked on the Interactions API.
  unstatedOutput: {
    quality: "the model takes no quality option: its size tier is its only setting of detail",
    background:
      imageModel.transparentBackground === true
        ? "asked only for cut-out stills, pieces, image sheets and turnarounds with `nativeAlpha`"
        : "the model takes no background option and makes opaque images",
    ...(!INTERACTIONS_IMAGE_MODELS.has(model) && {
      outputFormat:
        "Google's imageConfig, which this model reads, takes no output format; it returns PNG",
    }),
  },
  outputGrant: googleGrant,
  providerTerms: googleTerms,
  providerTermsAsOf: googleTermsAsOf,
});

/** Enable transparent backgrounds for cut-out calls by default. */
const withNativeAlpha = (route: Route): Route => ({ ...route, nativeAlpha: true });

/** Gemini 3-era image models take these ratios; the Flash-class ones also 1:4 to 8:1. */
const GEMINI_RATIOS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];
const GEMINI_WIDE_RATIOS = [...GEMINI_RATIOS, "1:4", "4:1", "1:8", "8:1"];
const GEMINI_NO_SEED = "the model takes no seed and rejects one with HTTP 400";

/**
 * The gateway adapter's routes by model beyond its defaults: Google's Gemini image models,
 * which the gateway serves as language models that return images. Prices are the gateway's
 * `GET /v1/models` listing; an input image counts as at most 1,120 tokens; thinking
 * is capped at 4,096 output tokens and forecast there, except on Nano Banana 3, which can think
 * past it and is forecast at 8,192. Each estimate is the worst case of one call
 * at 1K with 14 references; a route's own size moves it to that size's tier (`resolveRoute`).
 */
const GEMINI_IMAGE_ROUTES: Readonly<Record<string, Route>> = {
  // Native alpha is the default: it failed stage's cut-out less than matting
  // (`bench/native-alpha/`).
  "google/gemini-nano-banana-3": withNativeAlpha(
    geminiImageRoute("google/gemini-nano-banana-3", {
      noSeed: GEMINI_NO_SEED,
      aspectRatios: GEMINI_WIDE_RATIOS,
      sizeTiers: [
        { tier: "512", edgePx: 512, usd: 0.0336 },
        { tier: "1K", edgePx: 1024, usd: 0.0336 },
        { tier: "2K", edgePx: 2048, usd: 0.0504 },
        { tier: "4K", edgePx: 4096, usd: 0.1134 },
      ],
      maxReferences: 14,
      inputUsdPerMillion: 1.5,
      outputUsdPerMillion: 7.5,
      imageInputTokens: 1120,
      // Held in the `bench/nb3-limits/` probe, but a run saw thinking pass it (6,358 tokens).
      // 8,192 covers every call measured so far at its own tier and reference count.
      maxOutputTokens: 4096,
      forecastOutputTokens: 8192,
      transparentBackground: true,
    }),
  ),
  "google/gemini-nano-banana-2.1": geminiImageRoute("google/gemini-nano-banana-2.1", {
    noSeed: GEMINI_NO_SEED,
    aspectRatios: GEMINI_WIDE_RATIOS,
    sizeTiers: [
      { tier: "1K", edgePx: 1024, usd: 0.0336 },
      { tier: "2K", edgePx: 2048, usd: 0.0504 },
      { tier: "4K", edgePx: 4096, usd: 0.1134 },
    ],
    maxReferences: 14,
    inputUsdPerMillion: 1.5,
    outputUsdPerMillion: 7.5,
    imageInputTokens: 1120,
    maxOutputTokens: 4096,
  }),
  "google/gemini-3-pro-image": geminiImageRoute("google/gemini-3-pro-image", {
    noSeed: GEMINI_NO_SEED,
    aspectRatios: GEMINI_RATIOS,
    sizeTiers: [
      { tier: "1K", edgePx: 1024, usd: 0.1344 },
      { tier: "2K", edgePx: 2048, usd: 0.1344 },
      { tier: "4K", edgePx: 4096, usd: 0.24 },
    ],
    maxReferences: 14,
    inputUsdPerMillion: 2,
    outputUsdPerMillion: 12,
    imageInputTokens: 1120,
    maxOutputTokens: 4096,
  }),
};

/** The Stability adapter's default routes: audio on Stable Audio 2.5. */
export const STABILITY_DEFAULT_ROUTES: Readonly<Record<string, Route>> = {
  audio: { ...stableAudio25Route, audioDuration: STABLE_AUDIO_25 },
};

/**
 * ElevenLabs Sound Effects v3, direct, on a paid plan The grant's plan is
 * replaced on each call by the account's tier as the adapter reads it; the output is non-exclusive.
 * Its estimate is the published $0.12 a minute for the longest clip the API makes (30 s); each
 * call reserves the rate times its own requested duration.
 */
export const ELEVENLABS_DEFAULT_ROUTES: Readonly<Record<string, Route>> = {
  audio: {
    model: "eleven_text_to_sound_v3",
    audioDuration: ELEVEN_SOUND,
    estimatedCostUsd: 0.06,
    providerOptions: { elevenlabs: { sampleRate: 44100 } },
    outputGrant: {
      license: "LicenseRef-elevenlabs-paid",
      plan: "paid",
      commercial: true,
      relabel: true,
      exclusive: false,
    },
    providerTerms:
      'ElevenLabs Terms of Service, paid plan (as of 2026-11-18): paid plans may use output commercially; free plans are non-commercial only. You keep the rights in output. Output is non-exclusive: it may not be unique across users. ElevenLabs may use content to improve its services, with a "Data use" opt-out that applies from the day it is set.',
    providerTermsAsOf: "2026-11-18",
  },
};

/**
 * Audio routes the design refuses, each with its reason (docs/settings.md): a route of
 * the `audio` role that matches one is unavailable, naming the reason, before any reservation.
 */
export const REFUSED_AUDIO_ROUTES: readonly {
  reason: string;
  matches: (route: Route, adapter: string) => boolean;
}[] = [
  {
    reason: "its model is licensed CC BY-NC (non-commercial), and a sold game is commercial use",
    matches: (route) =>
      /(^|-)NC(-|$)/.test(route.outputGrant?.license ?? "") ||
      /(^|[/_-])(musicgen|audiogen)([._-]|$)/i.test(route.model),
  },
  {
    reason:
      "it is open-weight Stable Audio hosted by a third party: the Stability AI Community License needs registration, ends above $1,000,000 of revenue and does not say how a host's outputs are covered",
    // The scripted stand-in serves the core defaults, Stability's included, and reaches no host.
    matches: (route, adapter) =>
      adapter !== "stability" &&
      adapter !== STAND_IN_ADAPTER &&
      /stable[-_ ]?audio/i.test(route.model),
  },
  {
    reason:
      "it reaches ElevenLabs through the AI Gateway, whose terms do not say which ElevenLabs rights tier applies",
    matches: (route, adapter) =>
      adapter === "vercel-ai-gateway" && /^elevenlabs\//i.test(route.model),
  },
  {
    reason:
      "it is Eleven Music, whose plans below Enterprise exclude games outside its Indie Game definition, which Assetgrove cannot verify",
    // Only ElevenLabs' own ids: `eleven_music*` anywhere, a bare `music_v1` only on ElevenLabs
    // (its adapter, or an `elevenlabs/` model id). Another vendor's `music-…` model is not this.
    matches: (route, adapter) => {
      const model = route.model.replace(/^elevenlabs\//i, "");
      const eleven = adapter === "elevenlabs" || /^elevenlabs\//i.test(route.model);
      return /^eleven[-_]?music([-_]|$)/i.test(model) || (eleven && /^music([-_]|$)/i.test(model));
    },
  },
  {
    reason: "its vendor has no public API",
    matches: (route) => /(^|\/)(suno|udio)([/_-]|$)/i.test(route.model),
  },
];

/** Fill just the options a settings override leaves out. */
function withModelOutput(route: Route, role: string | undefined): void {
  if (route.imageModel !== undefined && role === "edit") route.inputShaped = true;
  if (!isOpenAIImage(route.model) || route.imagePricing === undefined) return;
  const own = route.providerOptions;
  const { output_format, ...options } = own?.["openai"] ?? {};
  route.providerOptions = {
    ...own,
    openai: {
      ...OPENAI_IMAGE_OUTPUT.openai,
      ...(output_format !== undefined && { outputFormat: output_format }),
      ...options,
    },
  };
}

/**
 * Nano Banana 3's route at `size` (none: 1K, at the ratio of the image it edits), its estimate the
 * worst case at that size's tier.
 */
function nanoBanana3(size: string | undefined): Route {
  const route = structuredClone(GEMINI_IMAGE_ROUTES["google/gemini-nano-banana-3"]!);
  if (size === undefined) return route;
  const sent = languageImageSettings(route.model, route.imageModel!, size);
  if (!("settings" in sent)) throw new Error(`Nano Banana 3 at ${size}: ${sent.refused}`);
  return {
    ...route,
    size,
    estimatedCostUsd: imageForecastUsd(route.imageModel!, {
      promptBytes: IMAGE_PLAN_PROMPT_BYTES,
      references: route.imageModel!.maxReferences,
      ...(sent.settings.imageSize !== undefined && { imageSize: sent.settings.imageSize }),
    }),
  };
}

/** The thinking level `lookdev` and `turnaround` ask of Nano Banana 3. */
export const LOW_THINKING: Readonly<Record<string, Record<string, unknown>>> = {
  google: { thinkingConfig: { thinkingLevel: "low" } },
};

/**
 * `lookdev` and `turnaround`'s route: Nano Banana 3 at low thinking, which
 * reduced the measured cost per pass (docs/decisions/image-models.md).
 * Thinking is still sent at 4,096 tokens and reserved at 8,192.
 */
function nanoBanana3Low(size: string): Route {
  return { ...nanoBanana3(size), providerOptions: structuredClone(LOW_THINKING) };
}

const anthropicGrant: OutputGrant = {
  license: "LicenseRef-anthropic-api",
  plan: "api",
  commercial: true,
  relabel: true,
};
const anthropicTerms = "Anthropic Commercial Terms of Service and Usage Policy (as of 2026-11-14)";
const anthropicTermsAsOf = "2026-11-14";
const opusVision = {
  model: "anthropic/claude-opus-5.6",
  outputGrant: anthropicGrant,
  providerTerms: anthropicTerms.replace(" (as", ", via Vercel AI Gateway (as"),
  providerTermsAsOf: anthropicTermsAsOf,
};
const openaiGrant: OutputGrant = {
  license: "LicenseRef-openai-api",
  plan: "api",
  commercial: true,
  relabel: true,
};
const openaiTerms = "OpenAI Services Agreement and Usage Policies (as of 2026-11-14)";
const openaiTermsAsOf = "2026-11-14";

function puppetPaint(): Route {
  const route: Route = {
    model: "openai/" + DEFAULT_OPENAI_IMAGE,
    estimatedCostUsd: 0,
    size: "1536x1024",
    nativeAlpha: true,
    imagePricing: OPENAI_IMAGE_PRICES.get(DEFAULT_OPENAI_IMAGE)!,
    providerOptions: OPENAI_IMAGE_OUTPUT,
    outputGrant: openaiGrant,
    providerTerms: openaiTerms.replace(" (as", ", via Vercel AI Gateway (as"),
    providerTermsAsOf: openaiTermsAsOf,
  };
  route.estimatedCostUsd = imageCallEstimateUsd(route, 1);
  return route;
}

/**
 * The core default routes, each with the grant its terms give: the gateway survey
 * (docs/models.md) for the 2D operations, Tripo for the 3D ones. Each adapter's `defaultRoutes`
 * is its part of this table; the scripted adapter, the test stand-in, serves all of it.
 */
export const defaultRoutes: Routes = {
  // Nano Banana 3 passes at least as often as its competitors in every
  // bench test, at about a third of the cost per pass (docs/decisions/image-models.md#nano-banana-3-is-the-default-for-still-sheet-and-edit).
  still: { ...nanoBanana3("1024x1024"), styleReferences: 4 },
  // No size: an edit asks the ratio nearest the image it edits (`Route.inputShaped`).
  edit: { ...nanoBanana3(undefined), inputShaped: true },
  sheet: { ...nanoBanana3("1536x1024"), styleReferences: 4 },
  compare: { ...opusVision, estimatedCostUsd: 0.02 },
  vision: {
    model: "google/gemini-3-flash",
    // Uncapped vision calls settled at $0.0201 in real checks and $0.0319 in look-dev.
    estimatedCostUsd: 0.032,
    // The gateway's prices (GET /v1/models); Gemini 3 counts an image at its default
    // (high) media resolution as at most 1120 tokens. Only a call that caps its output uses them.
    tokenPricing: { inputUsdPerMillion: 0.5, outputUsdPerMillion: 3, imageTokens: 1120 },
    outputGrant: {
      license: "LicenseRef-google-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms:
      "Google Gemini API Additional Terms of Service, via Vercel AI Gateway (as of 2026-11-07)",
    providerTermsAsOf: "2026-11-07",
  },
  identity: {
    // The image eval: best on identity with reference images; `openai/gpt-6-luna-decisions`
    // is the alternate. About $0.00003 per answer; the estimate is a deliberate upper bound.
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-08)",
    providerTermsAsOf: "2026-11-08",
  },
  // The prompt policy's model check: one Boolean decision on a request's prompt text,
  // text only, on the same typed decision model and upper bound as identity.
  [PROMPT_POLICY_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-15)",
    providerTermsAsOf: "2026-11-15",
  },
  // The brief policy's model check: one Boolean decision per protected bible field on
  // whether a brief's or the compiler's text departs from the bible; same model and bound.
  [BRIEF_POLICY_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-15)",
    providerTermsAsOf: "2026-11-15",
  },
  // Which view a 3D request's reference shows: one typed choice decision per image, on the
  // same typed decision model and upper bound as identity.
  [REFERENCE_VIEW_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-15)",
    providerTermsAsOf: "2026-11-15",
  },
  // Which way a generated 3D model faces: one typed choice decision per candidate on four
  // free renders of the raw mesh, on the same typed decision model and upper bound.
  [MODEL3D_FACING_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-15)",
  },
  // Whether each look-dev identity marking is kept, drifted or missing: one typed choice
  // decision per marking, view and season render, on the same typed decision model and bound.
  [LOOKDEV_MARKING_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-15)",
  },
  // Whether an asset made under another bible version should be redone: one Boolean
  // decision per asset and version pair, shown its thumbnail; same model and bound as identity.
  [STALENESS_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-16)",
    providerTermsAsOf: "2026-11-16",
  },
  // Which motion template describes an animation family: one typed choice decision per
  // undecided family, text only, on the same typed decision model and upper bound as identity.
  [MOTION_TEMPLATE_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-16)",
    providerTermsAsOf: "2026-11-16",
  },
  // Whether stage's cut-out lost part of the subject or kept background: one Boolean
  // decision per still or sprite-strip candidate, on the same typed decision model and bound.
  [CUTOUT_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-17)",
    providerTermsAsOf: "2026-11-17",
  },
  // Where each landmark of a still's composition reference lies in a candidate: two Score
  // decisions per landmark, on the same typed decision model and bound as the cut-out check.
  [LANDMARK_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-17)",
    providerTermsAsOf: "2026-11-17",
  },
  // Which side of the character a sided feature is on in a filled facing: one choice
  // decision per feature and facing, on the same typed decision model and bound.
  [HANDEDNESS_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-12-04)",
    providerTermsAsOf: "2026-12-04",
  },
  // What an ambiguous blob on a sheet is: one choice decision per blob slicing cannot tell
  // by area, at most 24 per sheet (SHEET_BLOB_LIMIT), on the same typed decision model and bound.
  [SHEET_BLOB_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-17)",
    providerTermsAsOf: "2026-11-17",
  },
  // Whether a planned run's candidate violates the constitution or asset spec: one Boolean
  // decision per candidate, on the same typed decision model and upper bound as identity.
  [STYLE_VERDICT_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-16)",
    providerTermsAsOf: "2026-11-16",
  },
  // Plan-time brief decisions, on the same typed decision model and upper bound as identity.
  [BRIEF_CLAMP_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-16)",
    providerTermsAsOf: "2026-11-16",
  },
  [UI_ASSET_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-16)",
    providerTermsAsOf: "2026-11-16",
  },
  // Whether a material map flickers between two frames: one choice decision per channel and
  // frame pair still over the flicker bound where the albedo is unchanged, same model and bound.
  [MAP_FLICKER_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-17)",
    providerTermsAsOf: "2026-11-17",
  },
  // Which library clip a requested animation family is: one choice decision per family that
  // is not exactly a library key, same model and bound.
  [CLIP_MAP_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-17)",
    providerTermsAsOf: "2026-11-17",
  },
  "puppet-facing": {
    model: "google/gemini-decision-2",
    estimatedCostUsd: 0.001,
    outputGrant: { license: "LicenseRef-google-api", plan: "api", commercial: true, relabel: true },
    providerTerms:
      "Google Gemini API Additional Terms of Service, via Vercel AI Gateway (as of 2026-11-07)",
    providerTermsAsOf: "2026-11-07",
  },
  "puppet-joints": {
    ...opusVision,
    estimatedCostUsd: 0.45,
    shortReadingUsd: 0.1,
    correctionUsd: 0.15,
  },
  "puppet-paint": puppetPaint(),
  // Identity as a choice among the whole cast's references: one vision call per candidate.
  [IDENTITY_CAST_OPERATION]: {
    model: "openai/gpt-6.1-terra",
    estimatedCostUsd: 0.02,
    outputGrant: {
      license: "LicenseRef-openai-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms:
      "OpenAI Services Agreement and Usage Policies, via Vercel AI Gateway (as of 2026-11-11)",
    providerTermsAsOf: "2026-11-11",
  },
  // Whether an identity record's written signature agrees with its own approved references.
  [IDENTITY_CHECK_OPERATION]: {
    model: "openai/gpt-6.1-terra",
    estimatedCostUsd: 0.02,
    outputGrant: {
      license: "LicenseRef-openai-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms:
      "OpenAI Services Agreement and Usage Policies, via Vercel AI Gateway (as of 2026-11-11)",
    providerTermsAsOf: "2026-11-11",
  },
  // Identity flicker: one typed Boolean decision per consecutive frame pair and the loop
  // seam, on the typed decision model and its upper bound.
  flicker: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-15)",
    providerTermsAsOf: "2026-11-15",
  },
  // $0.40 with standard texture on either model: measured on v3.1, listed for v3.5.
  model3d: {
    model: `tripo/${TRIPO_STANDARD}`,
    smallMesh: { maxTriangles: TRIPO_GAME_LIMIT, model: `tripo/${TRIPO_GAME}` },
    estimatedCostUsd: 0.4,
    forward: "+x",
    outputGrant: tripoGrant,
    providerTerms: tripoTerms,
    providerTermsAsOf: tripoTermsAsOf,
    providerOptions: {
      tripo: { texture: true, pbr: true },
    },
  },
  rig3d: {
    model: "tripo/animate-rig",
    estimatedCostUsd: 0.25,
    outputGrant: tripoGrant,
    providerTerms: tripoTerms,
    providerTermsAsOf: tripoTermsAsOf,
    rigTypes: { quadruped: "quadruped", biped: "biped" },
    providerOptions: {
      tripo: {
        spec: "tripo",
        rigVersions: TRIPO_RIG,
      },
    },
  },
  // Tripo's animation library retargeted onto the rig.
  clips3d: {
    model: "tripo/animate-retarget",
    estimatedCostUsd: 0.1,
    perClip: true,
    outputGrant: tripoGrant,
    providerTerms: tripoTerms,
    providerTermsAsOf: tripoTermsAsOf,
    library: {
      biped: {
        idle: { clip: "preset:idle", loop: true },
        walk: { clip: "preset:walk", loop: true },
        run: { clip: "preset:run", loop: true },
        jump: { clip: "preset:jump", loop: false },
        turn: { clip: "preset:turn", loop: false },
        hurt: { clip: "preset:hurt", loop: false },
        fall: { clip: "preset:fall", loop: false },
        climb: { clip: "preset:climb", loop: false },
        dive: { clip: "preset:dive", loop: false },
        slash: { clip: "preset:slash", loop: false },
        shoot: { clip: "preset:shoot", loop: false },
      },
      // Tripo's library has one quadruped clip (probed: `preset:quadruped:idle`,
      // `:run`, `:trot` and others are refused as invalid animation names).
      quadruped: {
        walk: { clip: "preset:quadruped:walk", loop: true },
      },
    },
  },
  // Look-dev: each flat-lit render of a picked 3D character repainted in the look its
  // approved references and the bible define, then projected back onto the model's own UVs.
  // Turnaround: its own route, so a sheet is redrawn from the photos rather than edited
  // from them; the reference-driven model the other core routes with references use.
  [TURNAROUND_OPERATION]: nanoBanana3Low(TURNAROUND_SQUARE),
  // Turnaround: whether each view shows the subject alone, on the typed decision model.
  [TURNAROUND_SUBJECT_OPERATION]: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-15)",
    providerTermsAsOf: "2026-11-15",
  },
  [LOOKDEV_OPERATION]: nanoBanana3Low("1024x1024"),
  // Look-dev: where the eyes and nose are on a close-up render, as pixel points and radii.
  [LOOKDEV_LOCATE_OPERATION]: {
    model: "google/gemini-3-flash",
    estimatedCostUsd: 0.02,
    outputGrant: {
      license: "LicenseRef-google-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms:
      "Google Gemini API Additional Terms of Service, via Vercel AI Gateway (as of 2026-11-07)",
    providerTermsAsOf: "2026-11-07",
  },
  // Look-dev: one season's groom (lengths, densities, tip tint) read from the target's traits.
  [LOOKDEV_GROOM_OPERATION]: {
    model: "google/gemini-3-flash",
    estimatedCostUsd: 0.02,
    outputGrant: {
      license: "LicenseRef-google-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms:
      "Google Gemini API Additional Terms of Service, via Vercel AI Gateway (as of 2026-11-07)",
    providerTermsAsOf: "2026-11-07",
  },
  // Look-dev: where each identity marking and the coat beside it are, in a turnaround view
  // and the lit renders of the same view, for the deterministic markings check.
  // Low thinking: boxing markings needs no long reasoning, and at the default
  // level the call ran long enough to time out at the gateway relay in two real runs.
  [LOOKDEV_MARKINGS_OPERATION]: {
    model: "google/gemini-3-flash",
    estimatedCostUsd: 0.02,
    providerOptions: { google: { thinkingConfig: { thinkingLevel: "low" } } },
    outputGrant: {
      license: "LicenseRef-google-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms:
      "Google Gemini API Additional Terms of Service, via Vercel AI Gateway (as of 2026-11-12)",
    providerTermsAsOf: "2026-11-12",
  },
  // Holes: one typed Boolean decision per frame (the frame before and after background
  // removal, or its enclosed see-through areas marked), on the typed decision model.
  holes: {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-15)",
    providerTermsAsOf: "2026-11-15",
  },
  // Fix-frame's scale: one typed choice among candidate sizes, on the typed decision model.
  "fix-scale": {
    model: "perplexity/pplx-decider-v1.2",
    estimatedCostUsd: 0.001,
    outputGrant: {
      license: "LicenseRef-perplexity-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Perplexity API Terms of Service, via Vercel AI Gateway (as of 2026-11-15)",
    providerTermsAsOf: "2026-11-15",
  },
  // Prompt compilation for plan (the planning role) and material QA: the vision model.
  compiler: {
    model: "google/gemini-3-flash",
    estimatedCostUsd: 0.02,
    outputGrant: googleGrant,
    providerTerms: googleTerms,
    providerTermsAsOf: googleTermsAsOf,
  },
  "material-qa": {
    model: "google/gemini-3-flash",
    estimatedCostUsd: 0.02,
    outputGrant: googleGrant,
    providerTerms: googleTerms,
    providerTermsAsOf: googleTermsAsOf,
  },
  // Audio (docs/settings.md, "Audio routes"): Stability's default, served by the Stability adapter.
  [AUDIO_OPERATION]: stableAudio25Route,
  // Image-to-video for animation cycles: a 5 s clip; the estimate is the upper bound at the
  // pro rate without audio ($0.07/s). The mode is pinned here and the gateway adapter never asks
  // for audio, so the request is the one the estimate prices.
  [VIDEO_OPERATION]: {
    model: "klingai/kling-v2.6-i2v",
    estimatedCostUsd: 0.35,
    providerOptions: { klingai: { mode: "pro" } },
    outputGrant: {
      license: "LicenseRef-klingai-api",
      plan: "api",
      commercial: true,
      relabel: true,
    },
    providerTerms: "Kling AI API Terms of Service, via Vercel AI Gateway (as of 2026-12-04)",
    providerTermsAsOf: "2026-12-04",
  },
};

/**
 * The date each default route's model's prices were listed, by model id: the gateway
 * listing or measurement its estimate comments name, else the survey that read its terms. Every
 * core adapter's default route has one (`src/prices.ts`).
 */
export const PRICES_LISTED_ON: Readonly<Record<string, string>> = {
  "anthropic/claude-opus-5.6": "2027-01-01",
  ["openai/" + DEFAULT_OPENAI_IMAGE]: "2026-12-27",
  "openai/gpt-6-luna": "2026-12-27",
  "typesafe/jev": "2026-12-22",
  "google/nano-banana-3": "2026-12-22",
  "bria/rmbg-3.0": "2026-12-22",
  "klingai/kling-v4": "2026-12-22",
  "google/lyria-4": "2026-12-22",
  "elevenlabs/eleven-text-to-sound-v3": "2026-12-22",
  ...Object.fromEntries(Array.from(OPENAI_IMAGE_PRICES.keys(), (model) => [model, "2026-12-27"])),
  "google/gemini-nano-banana-3": "2026-12-09",
  "google/gemini-3.8-flash": "2027-01-01",
  "google/gemini-decision-2": "2026-12-31",
  "google/gemini-3-flash": "2026-12-04",
  "google/gemini-3-flash-preview": "2026-12-16",
  "perplexity/pplx-decider-v1.2": "2026-11-08",
  "openai/gpt-6.1-terra": "2026-11-11",
  "gpt-6.1-terra": "2026-11-14",
  "klingai/kling-v2.6-i2v": "2026-12-04",
  [museVideo.model]: "2026-12-31",
  "tripo/P2-20260801": "2026-12-27",
  "tripo/v3.1-20260211": "2026-12-27",
  "tripo/v3.5-20261108": "2026-12-27",
  "tripo/animate-rig": "2026-12-27",
  "tripo/animate-retarget": "2026-12-27",
  "stable-audio-2.5": "2026-11-18",
  eleven_text_to_sound_v3: "2026-11-18",
  "bytedance-seed/seed-audio-1-0": "2026-12-16",
  "claude-opus-5-6": "2027-01-01",
  "claude-sonnet-5-5": "2026-11-14",
  "claude-haiku-5-5": "2026-11-14",
};

/** The 3D operations, served by Tripo; every other core default is a gateway route. */
const MODEL3D_OPERATIONS = new Set(["model3d", "rig3d", "clips3d"]);

function pick(keep: (operation: string) => boolean): Record<string, Route> {
  return Object.fromEntries(Object.entries(defaultRoutes).filter(([op]) => keep(op)));
}

/** The gateway adapter's default routes: the 2D operations of the core defaults. */
export const GATEWAY_DEFAULT_ROUTES: Readonly<Record<string, Route>> = pick(
  (op) => !MODEL3D_OPERATIONS.has(op) && op !== AUDIO_OPERATION,
);
/** The Tripo adapter's default routes: the 3D operations of the core defaults. */
export const TRIPO_DEFAULT_ROUTES: Readonly<Record<string, Route>> = pick((op) =>
  MODEL3D_OPERATIONS.has(op),
);

/** The role each operation maps to (design section 12). */
export const OPERATION_ROLES: Readonly<Record<string, string>> = {
  still: "image",
  sheet: "image",
  edit: "edit",
  [LOOKDEV_OPERATION]: "edit",
  [TURNAROUND_OPERATION]: "edit",
  fix: "edit",
  vision: "vision",
  compare: "vision",
  [LOOKDEV_LOCATE_OPERATION]: "vision",
  [LOOKDEV_GROOM_OPERATION]: "vision",
  [LOOKDEV_MARKINGS_OPERATION]: "vision",
  "puppet-facing": "decisions",
  "puppet-joints": "vision",
  "puppet-paint": "edit",
  [IDENTITY_CAST_OPERATION]: "vision",
  [IDENTITY_CHECK_OPERATION]: "vision",
  "material-qa": "vision",
  identity: "decisions",
  flicker: "decisions",
  holes: "decisions",
  "fix-scale": "decisions",
  [PROMPT_POLICY_OPERATION]: "decisions",
  [BRIEF_POLICY_OPERATION]: "decisions",
  [REFERENCE_VIEW_OPERATION]: "decisions",
  [MODEL3D_FACING_OPERATION]: "decisions",
  [LOOKDEV_MARKING_OPERATION]: "decisions",
  [STALENESS_OPERATION]: "decisions",
  [MOTION_TEMPLATE_OPERATION]: "decisions",
  [CUTOUT_OPERATION]: "decisions",
  [LANDMARK_OPERATION]: "decisions",
  [HANDEDNESS_OPERATION]: "decisions",
  [SHEET_BLOB_OPERATION]: "decisions",
  [STYLE_VERDICT_OPERATION]: "decisions",
  [BRIEF_CLAMP_OPERATION]: "decisions",
  [UI_ASSET_OPERATION]: "decisions",
  [MAP_FLICKER_OPERATION]: "decisions",
  [CLIP_MAP_OPERATION]: "decisions",
  [TURNAROUND_SUBJECT_OPERATION]: "decisions",
  compiler: "planning",
  model3d: "model3d",
  rig3d: "rig3d",
  clips3d: "clips3d",
  [AUDIO_OPERATION]: "audio",
  speech: "speech",
  [VIDEO_OPERATION]: "video",
};

/** The kinds of image or model a call can carry beside its text, each as init describes it. */
export const SENT_KINDS = {
  photos: "the files given as --photo, as displayed and without their metadata",
  references:
    "images the style bible lists: anchors, a subject's references, an identity lock's turnaround and references (a picked turnaround's views among them)",
  sources:
    "other files a command or a spec names: a key pose, a sheet, a mask, an albedo, a first or last frame",
  library: "approved assets of the project's library, or renders of them",
  generated:
    "what Assetgrove made in this or an earlier run: candidates, renders, crops, contact sheets, palette swatches, a model's handle at its provider",
} as const;
export type SentKind = keyof typeof SENT_KINDS;

/**
 * What each operation's calls can carry beside their text: the most its call sites send, so a
 * provider is told of a kind when any route to it can carry one. None: text only. A call that
 * carries a photo (`LoadedReference.photo`) on an operation not listed with `photos` is refused (src/calls.ts), so a
 * provider init says receives none never gets one. An operation outside this table (a kind's
 * own, a settings route of another name) is reported as undeclared.
 */
export const OPERATION_SENDS: Readonly<Record<string, readonly SentKind[]>> = {
  still: ["references", "sources", "library", "generated"],
  sheet: ["references", "sources", "library", "generated"],
  edit: ["references", "sources", "library", "generated"],
  [LOOKDEV_OPERATION]: ["references", "library", "generated"],
  [TURNAROUND_OPERATION]: ["photos"],
  fix: [],
  vision: ["references", "sources", "library", "generated"],
  compare: ["library", "generated"],
  [LOOKDEV_LOCATE_OPERATION]: ["references", "library", "generated"],
  [LOOKDEV_GROOM_OPERATION]: ["references"],
  [LOOKDEV_MARKINGS_OPERATION]: ["references", "library", "generated"],
  "puppet-facing": ["references", "generated"],
  "puppet-joints": ["references", "sources", "library", "generated"],
  "puppet-paint": ["references", "sources", "library", "generated"],
  [IDENTITY_CAST_OPERATION]: ["references", "sources", "library", "generated"],
  [IDENTITY_CHECK_OPERATION]: ["references"],
  "material-qa": ["sources", "generated"],
  identity: ["references", "sources", "library", "generated"],
  flicker: ["sources", "library", "generated"],
  holes: ["sources", "library", "generated"],
  "fix-scale": ["sources", "generated"],
  [PROMPT_POLICY_OPERATION]: [],
  [BRIEF_POLICY_OPERATION]: [],
  [REFERENCE_VIEW_OPERATION]: ["photos", "references"],
  [MODEL3D_FACING_OPERATION]: ["references", "generated"],
  [LOOKDEV_MARKING_OPERATION]: ["references", "library", "generated"],
  [STALENESS_OPERATION]: ["library"],
  [MOTION_TEMPLATE_OPERATION]: [],
  [CUTOUT_OPERATION]: ["generated"],
  [LANDMARK_OPERATION]: ["generated"],
  [HANDEDNESS_OPERATION]: ["references", "generated"],
  [SHEET_BLOB_OPERATION]: ["sources", "generated"],
  [STYLE_VERDICT_OPERATION]: ["references", "sources", "generated"],
  [BRIEF_CLAMP_OPERATION]: [],
  [UI_ASSET_OPERATION]: [],
  [MAP_FLICKER_OPERATION]: ["sources", "generated"],
  [CLIP_MAP_OPERATION]: [],
  [TURNAROUND_SUBJECT_OPERATION]: ["generated"],
  compiler: ["references", "sources", "generated"],
  model3d: ["references"],
  rig3d: ["generated"],
  clips3d: ["generated"],
  // A music edit's parent and a new track's reference are picked library masters.
  [AUDIO_OPERATION]: ["library"],
  speech: [],
  [VIDEO_OPERATION]: ["references", "sources"],
};

/** The adapter capability each role needs. */
export const ROLE_CAPABILITY: Readonly<Record<string, string>> = {
  image: "image",
  edit: "edit",
  vision: "vision",
  decisions: "decide",
  planning: "vision",
  model3d: "model",
  rig3d: "rig",
  clips3d: "animate",
  audio: "audio",
  speech: "speech",
  video: "video",
};

/**
 * The core operation whose default route serves a role's operations that have no default of their
 * own: a kind's `pixel:still` (role image) starts from the default of `still`.
 */
export const ROLE_DEFAULT_OPERATION: Readonly<Record<string, string>> = {
  image: "still",
  edit: "edit",
  vision: "vision",
  decisions: "identity",
  planning: "compiler",
  model3d: "model3d",
  rig3d: "rig3d",
  clips3d: "clips3d",
  audio: AUDIO_OPERATION,
  speech: "speech",
  video: VIDEO_OPERATION,
};

/**
 * The role of an operation in `operations` (core's table by default, or core's plus the loaded
 * kinds'); undefined for an operation outside it.
 */
export function roleOf(
  operation: string,
  operations: Readonly<Record<string, string>> = OPERATION_ROLES,
): string | undefined {
  return Object.hasOwn(operations, operation) ? operations[operation] : undefined;
}

/** The settings fields that route an operation: its route, then its role. */
export function routeFields(
  operation: string,
  operations: Readonly<Record<string, string>> = OPERATION_ROLES,
): string[] {
  const role = roleOf(operation, operations);
  return [`routes.${operation}`, ...(role !== undefined ? [`roles.${role}`] : [])];
}

/** No configured provider serves an operation. Exit 2 `route_unavailable`, before any reservation. */
export class RouteUnavailableError extends Error {
  readonly code = "route_unavailable";
  readonly operation: string;
  /**
   * When the settings hold no provider entry: the ids to declare first with `settings change
   * --limit provider=<id>,...`, any one of which would serve the operation by its default route.
   */
  readonly providerIds?: readonly string[];
  constructor(operation: string, message: string, providerIds?: readonly string[]) {
    super(message);
    this.name = "RouteUnavailableError";
    this.operation = operation;
    if (providerIds !== undefined) this.providerIds = providerIds;
  }
}

/**
 * More than one configured provider could serve an operation and no route or role picks one.
 * Exit 2 `settings_invalid`: which provider serves it is the developer's choice, not an order.
 */
export class RouteAmbiguousError extends SettingsError {
  readonly operation: string;
  readonly candidates: readonly string[];
  readonly field: string;
  constructor(operation: string, candidates: readonly string[], field: string) {
    super(
      `settings.${field} is not set, and ${candidates.length} configured providers (${candidates.join(", ")}) could serve the ${operation} operation; set settings.${field} to the provider and model that should`,
    );
    this.name = "RouteAmbiguousError";
    this.operation = operation;
    this.candidates = candidates;
    this.field = field;
  }
}

/** A configured provider as resolution sees it: its settings id, its adapter and its entry. */
export interface RouteProvider {
  id: string;
  adapter: {
    id: string;
    capabilities: readonly string[];
    defaultRoutes?: Readonly<Record<string, Route>>;
    /** Its routes by model beyond its defaults (`ProviderAdapter.modelRoutes`). */
    modelRoutes?: Readonly<Record<string, Route>>;
  };
  /** The provider's settings entry; `free` lets an override leave out its estimate. */
  settings?: { free?: boolean };
}

/** JSON with object keys sorted, so equal options compare equal whatever their key order. */
function sortedJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

/** A route or role entry of the settings. */
type Override = Settings["routes"][string];

/** The explicit developer setting, without defaults or any need to load a provider. */
export function routeOverride(
  settings: Pick<Settings, "roles" | "routes">,
  operation: string,
  role: string | undefined,
): { field?: string; override?: Override } {
  if (Object.hasOwn(settings.routes, operation))
    return { field: `routes.${operation}`, override: settings.routes[operation]! };
  if (role !== undefined && Object.hasOwn(settings.roles, role))
    return { field: `roles.${role}`, override: settings.roles[role]! };
  return {};
}

/** The settable route fields an override sets, each a copy. */
function routeOptionsOf(override: Override): RouteOptions {
  const options: Record<string, unknown> = {};
  for (const field of ROUTE_FIELDS) {
    if (override[field] !== undefined) options[field] = structuredClone(override[field]);
  }
  return options as RouteOptions;
}

/**
 * The settable fields a route has that differ from its provider's default route for the operation
 * (compared as canonical JSON); undefined when none do, so a route on default options keys as before.
 */
function keyedRouteOptions(route: Route, base: Route | undefined): RouteOptions | undefined {
  const keyed: Record<string, unknown> = {};
  for (const field of ROUTE_FIELDS) {
    const value = route[field];
    if (value !== undefined && sortedJson(value) !== sortedJson(base?.[field])) {
      keyed[field] = structuredClone(value);
    }
  }
  return Object.keys(keyed).length > 0 ? (keyed as RouteOptions) : undefined;
}

/**
 * The adapter of the test stand-in. Its default routes mirror the core defaults, so it serves an
 * operation only when no other configured provider has a default route for it.
 */
const STAND_IN_ADAPTER = "scripted";

/**
 * The route of one operation: `settings.routes[op]` over `settings.roles[role]` over the default
 * route of the one configured provider whose adapter lists the operation, the scripted stand-in
 * serving only when no other does. When more than one provider could serve it and no route or role
 * picks one, throws `RouteAmbiguousError` (`settings_invalid`) naming the field to set: no order of
 * ids chooses. An override that names the default's provider and model (the default of the
 * override's own provider) keeps the whole default route. One that changes either belongs to
 * another (provider, model) pair, so it takes nothing from the default: it carries only its own `estimatedCostUsd`, `outputGrant` and `providerTerms`,
 * and it must set `estimatedCostUsd` unless its provider is `free` or the scripted stand-in
 * (`settings_invalid` otherwise). `providerOptions` follow the same rule: an override of the same
 * pair that names them replaces the default's whole, one that names none keeps the default's; a
 * changed pair carries only the ones it names. A route whose options differ from the default of its
 * own provider also gets them as `keyedProviderOptions`. The settable route fields (`ROUTE_FIELDS`:
 * `size`, `supportsSeed`, `styleReferences`, `forward`, `library`, `rigTypes`) follow the same rule field by field: one
 * the override sets replaces the default's, one it leaves out is kept on the same pair and absent on
 * a changed one; those that differ from the route's own default (the adapter's model route when the
 * override names one, else the default of the route's own provider) are its `keyedRouteOptions`. Throws `RouteUnavailableError` when the result names no
 * configured provider whose adapter has the role's capability. `declarable` is given only when the
 * settings hold no provider entry: the adapters a first entry can be declared for, the preferred
 * one first. The refusal then names the step that comes before any route (`providerIds`): the
 * preferred adapter when its default routes serve the operation, else every one whose do.
 */
export function resolveRoute(
  settings: Pick<Settings, "roles" | "routes">,
  operation: string,
  providers: readonly RouteProvider[],
  operations: Readonly<Record<string, string>> = OPERATION_ROLES,
  declarable: readonly RouteProvider["adapter"][] = [],
): Route {
  const role = roleOf(operation, operations);
  const capability = role !== undefined ? ROLE_CAPABILITY[role] : undefined;
  const fields = routeFields(operation, operations)
    .map((f) => `settings.${f}`)
    .join(" or ");
  const what = `the ${operation} operation${role !== undefined ? ` (role ${role})` : ""}`;
  // An operation of a kind, outside core's table, takes its role's default where its adapter has none of its own.
  const defaultFor = ({ adapter }: Pick<RouteProvider, "adapter">): Route | undefined =>
    adapter.defaultRoutes?.[operation] ??
    (role !== undefined && !Object.hasOwn(OPERATION_ROLES, operation)
      ? adapter.defaultRoutes?.[ROLE_DEFAULT_OPERATION[role] ?? ""]
      : undefined);
  const candidates = providers
    .filter((p) => p.adapter.id !== STAND_IN_ADAPTER && defaultFor(p))
    .map((p) => p.id)
    .sort();
  const { field, override } = routeOverride(settings, operation, role);
  const defaultOf = (id: string | undefined): Route | undefined => {
    const p = providers.find((q) => q.id === id);
    const base = p !== undefined ? defaultFor(p) : undefined;
    return p !== undefined && base !== undefined
      ? { ...structuredClone(base), provider: p.id }
      : undefined;
  };
  let fallback: Route | undefined;
  /** The route's own default when it is an adapter's model route; else its provider's default. */
  let keyBase: Route | undefined;
  if (override !== undefined) {
    fallback = defaultOf(override.provider);
    // A model the adapter knows beyond its default carries its own terms, grant and estimate.
    const p = providers.find((q) => q.id === override.provider);
    // Existing init settings select the provider's priced vision pair for the whole role.
    // Keep its own terms and estimate when compare has a different default.
    const vision = p?.adapter.defaultRoutes?.["vision"];
    if (
      operation === "compare" &&
      field === "roles.vision" &&
      fallback?.model !== override.model &&
      vision?.model === override.model
    )
      fallback = { ...structuredClone(vision), provider: override.provider };
    const known =
      fallback?.model === override.model ? undefined : p?.adapter.modelRoutes?.[override.model];
    if (p !== undefined && known !== undefined) {
      fallback = {
        ...(known.imagePricing && isOpenAIImage(known.model)
          ? forImageOperation(known, operation)
          : structuredClone(known)),
        provider: p.id,
      };
      keyBase = fallback;
    }
  } else if (candidates.length > 1) {
    throw new RouteAmbiguousError(
      operation,
      candidates,
      role !== undefined ? `roles.${role}` : `routes.${operation}`,
    );
  } else {
    fallback = defaultOf(candidates[0] ?? providers.find((p) => defaultFor(p))?.id);
  }
  let route: Route;
  /** The settings field of an override that changes the pair and sets no estimate. */
  let missingEstimate: string | undefined;
  if (override !== undefined) {
    const same = fallback?.provider === override.provider && fallback?.model === override.model;
    if (same) {
      // A date belongs to the terms text it was recorded for: new text without its own date
      // drops the default's date rather than claiming it.
      const { providerTermsAsOf: inheritedAsOf, ...base } = fallback!;
      const keepAsOf =
        override.providerTerms === undefined && inheritedAsOf !== undefined
          ? { providerTermsAsOf: inheritedAsOf }
          : {};
      route = {
        ...base,
        ...keepAsOf,
        ...(override.estimatedCostUsd !== undefined && {
          estimatedCostUsd: override.estimatedCostUsd,
        }),
        ...(override.outputGrant !== undefined && {
          outputGrant: structuredClone(override.outputGrant) as OutputGrant,
        }),
        ...(override.modelDeclarations !== undefined && {
          modelDeclarations: structuredClone(override.modelDeclarations),
        }),
        ...(override.providerTerms !== undefined && { providerTerms: override.providerTerms }),
        ...(override.providerTermsAsOf !== undefined && {
          providerTermsAsOf: override.providerTermsAsOf,
        }),
        ...(override.providerOptions !== undefined && {
          providerOptions: structuredClone(override.providerOptions),
        }),
        ...(override.trainingOptOut !== undefined && {
          trainingOptOut: { ...override.trainingOptOut },
        }),
        ...routeOptionsOf(override),
      };
      if (override.estimatedCostUsd !== undefined) {
        delete route.shortReadingUsd;
        delete route.correctionUsd;
      }
    } else {
      missingEstimate = override.estimatedCostUsd === undefined ? field : undefined;
      route = {
        provider: override.provider,
        model: override.model,
        estimatedCostUsd: override.estimatedCostUsd ?? 0,
        ...(override.outputGrant !== undefined && {
          outputGrant: structuredClone(override.outputGrant) as OutputGrant,
        }),
        ...(override.modelDeclarations !== undefined && {
          modelDeclarations: structuredClone(override.modelDeclarations),
        }),
        ...(override.providerTerms !== undefined && { providerTerms: override.providerTerms }),
        ...(override.providerTermsAsOf !== undefined && {
          providerTermsAsOf: override.providerTermsAsOf,
        }),
        ...(override.providerOptions !== undefined && {
          providerOptions: structuredClone(override.providerOptions),
        }),
        ...(override.trainingOptOut !== undefined && {
          trainingOptOut: { ...override.trainingOptOut },
        }),
        ...routeOptionsOf(override),
      };
    }
  } else if (fallback !== undefined) {
    route = fallback;
  } else {
    const serving = declarable
      .filter((adapter) => adapter.id !== STAND_IN_ADAPTER && defaultFor({ adapter }))
      .map((adapter) => adapter.id);
    const first = serving[0] === declarable[0]?.id ? serving.slice(0, 1) : serving;
    if (first.length > 0)
      throw new RouteUnavailableError(
        operation,
        `route unavailable: the developer settings hold no provider, so none serves ${what}; first declare one and the limit its key carries, which a person confirms: assetgrove settings change --limit provider=${first.join("|")},kind=<kind>,usd=<usd>`,
        first,
      );
    throw new RouteUnavailableError(
      operation,
      `route unavailable: no configured provider serves ${what}; set ${fields} in the developer settings to a configured provider${capability !== undefined ? ` whose adapter has the ${capability} capability` : ""}`,
    );
  }
  if (override?.useLimits)
    route.useLimits = [...(route.useLimits ?? []), ...structuredClone(override.useLimits)];
  if (override) delete route.smallMesh;
  if (
    operation === TURNAROUND_OPERATION &&
    route.imageModel &&
    settings.routes[operation]?.size === undefined
  ) {
    const options = route.providerOptions;
    if (ownImageOption(route.model, options, "imageSize") !== undefined) {
      // An inherited pixel size would mask both settings in the project's image options.
      delete route.size;
    } else if (ownImageOption(route.model, options, "aspectRatio") !== undefined) {
      delete route.size;
      const google = options!["google"]!;
      const config = google["imageConfig"];
      google["imageConfig"] = { ...(typeof config === "object" && config), imageSize: "2K" };
    } else route.size = TURNAROUND_SQUARE;
  }
  if (override?.size !== undefined) route.fixedSize = true;
  else if (
    route.imageModel &&
    (operation === STILL_OPERATION || role === "edit") &&
    (ownImageOption(route.model, route.providerOptions, "aspectRatio") !== undefined ||
      ownImageOption(route.model, route.providerOptions, "imageSize") !== undefined)
  )
    delete route.size;
  const complexity = route.providerOptions?.["openai"]?.["complexity"];
  if (
    complexity !== undefined &&
    isOpenAIImage(route.model) &&
    !acceptsComplexity(route.model, complexity)
  )
    throw new RouteUnavailableError(
      operation,
      `route unavailable: providerOptions.openai.complexity requires low, medium or high on GPT Image 2.6 for ${what}`,
    );
  withModelOutput(route, role);
  // A background named in settings takes precedence over the cut-out default.
  const background = override?.providerOptions?.["openai"]?.["background"];
  if (isOpenAIImage(route.model) && background !== undefined && override?.nativeAlpha === undefined)
    route.nativeAlpha = background === "transparent";
  if (route.providerOptions !== undefined) {
    const base = defaultOf(route.provider)?.providerOptions;
    if (base === undefined || sortedJson(route.providerOptions) !== sortedJson(base)) {
      route.keyedProviderOptions = structuredClone(route.providerOptions);
    }
  }
  // A model route's own fields are its defaults: only what the settings change from them is keyed.
  const keyed = keyedRouteOptions(
    route,
    keyBase !== undefined && keyBase.provider === route.provider && keyBase.model === route.model
      ? keyBase
      : defaultOf(route.provider),
  );
  if (keyed !== undefined) route.keyedRouteOptions = keyed;
  const provider = providers.find((p) => p.id === route.provider);
  if (provider === undefined) {
    throw new RouteUnavailableError(
      operation,
      `route unavailable: ${what} names provider "${route.provider}", which is not in the developer settings' providers`,
    );
  }
  if (role === "audio" || role === "speech") {
    if (
      provider.adapter.id === "codex-sound" &&
      (!route.codexSound ||
        !route.supportsSeed ||
        route.estimatedCostUsd !== 0 ||
        route.providerOptions !== undefined)
    )
      throw new RouteUnavailableError(
        operation,
        "Choose the sound model without provider options, cost or seed overrides",
      );
  }
  if (role === "audio") {
    const refused = REFUSED_AUDIO_ROUTES.find((r) => r.matches(route, provider.adapter.id));
    if (refused !== undefined)
      throw new RouteUnavailableError(
        operation,
        `route unavailable: ${what} names model "${route.model}" of provider "${provider.id}" (${provider.adapter.id} adapter), a refused audio route: ${refused.reason}`,
      );
  }
  if (capability !== undefined && !provider.adapter.capabilities.includes(capability)) {
    throw new RouteUnavailableError(
      operation,
      `route unavailable: ${what} names provider "${provider.id}", whose ${provider.adapter.id} adapter has no ${capability} capability; set ${fields} in the developer settings to a provider that has it`,
    );
  }
  if (role === "speech" && provider.adapter.id === "codex-sound")
    route.speechGateway = "codex-sound";
  else if (role === "speech") {
    const gateway = (["vercel", "openrouter", "cloudflare"] as const).find(
      (g) =>
        (provider.adapter.id === STAND_IN_ADAPTER ||
          provider.adapter.id === (g === "vercel" ? "vercel-ai-gateway" : g)) &&
        (stock[g].model === route.model || (g === "vercel" && route.model === directedModel)),
    );
    if (!gateway || route.providerOptions || route.supportsSeed)
      throw new RouteUnavailableError(
        operation,
        `speech requires a stock model on its gateway without provider options or seeds. Aura voices: ${stock.vercel.voices.join(", ")}`,
      );
    route.speechGateway = gateway;
  }
  if (provider.adapter.id === "cloudflare") {
    const supported =
      defaultFor(provider)?.model === route.model ||
      role === "speech" ||
      (role === "edit" && route.model === "google/nano-banana-3") ||
      (role === "audio" && route.model === "google/lyria-4") ||
      (role === "edit" && route.model === "bria/rmbg-3.0");
    if (!supported || route.supportsSeed === true)
      throw new RouteUnavailableError(
        operation,
        `route unavailable: Cloudflare does not support ${route.model}${route.supportsSeed ? " with a seed" : ""} for ${what}; change ${fields}`,
      );
  }
  if (route.imageModel !== undefined) {
    const name = routeName(provider.id, operation, route.model);
    const refuse = (reason: string) =>
      new RouteUnavailableError(
        operation,
        `route unavailable: route ${name} (${what}) ${reason}; change the route's size, seed or providerOptions setting in the developer settings`,
      );
    if (route.supportsSeed === true)
      throw refuse(`sets supportsSeed, but ${route.imageModel.noSeed}`);
    const sent = languageImageSettings(
      route.model,
      route.imageModel,
      route.size,
      route.providerOptions,
    );
    if ("refused" in sent) throw refuse(sent.refused);
    // An explicit smaller tier replaces the default 2K reservation. Keep any declared floor.
    const floor =
      operation === TURNAROUND_OPERATION && tierForecast(route)
        ? (override?.estimatedCostUsd ?? 0)
        : route.estimatedCostUsd;
    route.estimatedCostUsd = Math.max(
      floor,
      imageForecastUsd(route.imageModel, {
        promptBytes: IMAGE_PLAN_PROMPT_BYTES,
        references: route.imageModel.maxReferences,
        ...(sent.settings.imageSize !== undefined && { imageSize: sent.settings.imageSize }),
      }),
    );
  }
  if (route.audioModel !== undefined && route.supportsSeed === true)
    throw new RouteUnavailableError(
      operation,
      `route unavailable: route ${routeName(provider.id, operation, route.model)} (${what}) sets supportsSeed, but the model takes no seed; remove supportsSeed from the route in the developer settings`,
    );
  if (route.imagePricing !== undefined)
    // The plan's estimate is the worst case at the route's own size and quality.
    route.estimatedCostUsd = Math.max(
      isOpenAIImage(route.model) ? (override?.estimatedCostUsd ?? 0) : route.estimatedCostUsd,
      imageCallEstimateUsd(route, route.imagePricing.maxReferences),
    );
  if (
    missingEstimate !== undefined &&
    provider.settings?.free !== true &&
    provider.adapter.id !== STAND_IN_ADAPTER
  ) {
    throw new SettingsError(
      `settings.${missingEstimate} routes ${what} to provider "${route.provider}" and model "${route.model}", which is not that operation's default (provider, model) pair, and sets no estimatedCostUsd; set settings.${missingEstimate}.estimatedCostUsd to the most one call can cost, since every paid call reserves its estimate before it is made`,
    );
  }
  return route;
}

/** Every operation the settings could route: the role table's and the settings' own routes. */
export function knownOperations(
  settings: Pick<Settings, "routes">,
  operations: Readonly<Record<string, string>> = OPERATION_ROLES,
): string[] {
  return [...new Set([...Object.keys(operations), ...Object.keys(settings.routes)])];
}

/**
 * The routes of the settings, by operation. An operation no configured provider serves is absent,
 * and reading it throws its `RouteUnavailableError` (exit 2 `route_unavailable`), so a command
 * that plans a call on it stops before any reservation. An ambiguous operation is absent too, and
 * reading it throws `RouteAmbiguousError` (exit 2 `settings_invalid`).
 */
export function resolveRoutes(
  settings: Pick<Settings, "roles" | "routes">,
  providers: readonly RouteProvider[],
  operations: Readonly<Record<string, string>> = OPERATION_ROLES,
  declarable: readonly RouteProvider["adapter"][] = [],
): Routes {
  const resolved: Record<string, Route> = {};
  const unavailable = new Map<string, RouteUnavailableError | RouteAmbiguousError>();
  for (const operation of knownOperations(settings, operations)) {
    try {
      resolved[operation] = resolveRoute(settings, operation, providers, operations, declarable);
    } catch (error) {
      if (!(error instanceof RouteUnavailableError || error instanceof RouteAmbiguousError)) {
        throw error;
      }
      unavailable.set(operation, error);
    }
  }
  return new Proxy(resolved, {
    get(target, key, receiver) {
      if (typeof key === "string" && !Object.hasOwn(target, key)) {
        const error = unavailable.get(key);
        if (error instanceof RouteAmbiguousError) {
          throw new RouteAmbiguousError(error.operation, error.candidates, error.field);
        }
        if (error !== undefined)
          throw new RouteUnavailableError(error.operation, error.message, error.providerIds);
      }
      return Reflect.get(target, key, receiver) as unknown;
    },
  }) as Routes;
}

/** A model route has no operation until selected. Match the gateway's size and style
 * count for that operation, then let the settings override either independently. */
function forImageOperation(base: Route, operation?: string): Route {
  const route = structuredClone(base);
  const defaults = operation === undefined ? undefined : defaultRoutes[operation];
  // Exact-pixel models keep their square turnaround size independently of Gemini tiers.
  route.size = operation === TURNAROUND_OPERATION ? "1024x1024" : (defaults?.size ?? "1024x1024");
  if (defaults?.styleReferences !== undefined) route.styleReferences = defaults.styleReferences;
  route.estimatedCostUsd = imageCallEstimateUsd(route, route.imagePricing!.maxReferences);
  return route;
}

function openaiModels(prefix: string): Readonly<Record<string, Route>> {
  return Object.fromEntries(
    Array.from(OPENAI_IMAGE_PRICES, ([name, imagePricing]) => {
      const model = prefix + name;
      return [
        model,
        forImageOperation({
          model,
          imagePricing,
          estimatedCostUsd: 0,
          nativeAlpha: true,
          providerOptions: OPENAI_IMAGE_OUTPUT,
          outputGrant: openaiGrant,
          providerTerms: prefix ? `${openaiTerms} via Vercel AI Gateway` : openaiTerms,
          providerTermsAsOf: openaiTermsAsOf,
        }),
      ];
    }),
  );
}

export const OPENAI_MODEL_ROUTES = openaiModels("");
export const GATEWAY_MODEL_ROUTES: Readonly<Record<string, Route>> = {
  ...GEMINI_IMAGE_ROUTES,
  [museVideo.model]: museVideo,
  ...openaiModels("openai/"),
};

/** A direct adapter's model for one role, with its own per-call estimates. */
interface DirectModel {
  model: string;
  /** The most one call on this model can cost, in USD (a deliberate upper bound). */
  estimatedCostUsd: number;
  /** A larger bound for the operations that send or return more (e.g. a 1536x1024 sheet). */
  byOperation?: Readonly<Record<string, number>>;
}

/**
 * A direct adapter's default routes: every operation of the core defaults whose role is in
 * `models`, on that role's model at that model's own estimate, with the adapter's grant and terms.
 * The size is the core default's for the same operation; provider options are the gateway's and
 * are not carried, except on OpenAI image routes.
 */
function directRoutes(
  models: Readonly<Record<string, DirectModel>>,
  grant: OutputGrant,
  terms: string,
  termsAsOf: string,
): Readonly<Record<string, Route>> {
  const routes: Record<string, Route> = {};
  for (const [operation, route] of Object.entries(defaultRoutes)) {
    const role = roleOf(operation);
    const direct = role !== undefined ? models[role] : undefined;
    if (direct === undefined) continue;
    const image = OPENAI_MODEL_ROUTES[direct.model];
    if (image) {
      routes[operation] = forImageOperation(image, operation);
      continue;
    }
    routes[operation] = {
      model: direct.model,
      estimatedCostUsd: direct.byOperation?.[operation] ?? direct.estimatedCostUsd,
      ...(route.size !== undefined && { size: route.size }),
      outputGrant: { ...grant },
      providerTerms: terms,
      providerTermsAsOf: termsAsOf,
    };
  }
  return routes;
}

/**
 * The anthropic adapter's default routes (design section 12): vision, decisions and planning.
 * Anthropic has no image models, so image and edit stay with another adapter.
 */
export const ANTHROPIC_DEFAULT_ROUTES: Readonly<Record<string, Route>> = {
  ...directRoutes(
    {
      // Up to 16 images a call (identity-cast) at Sonnet's input price, with room for the answer.
      vision: { model: "claude-sonnet-5-5", estimatedCostUsd: 0.1 },
      planning: { model: "claude-sonnet-5-5", estimatedCostUsd: 0.1 },
      // Two images and a short structured answer at Haiku's price.
      decisions: { model: "claude-haiku-5-5", estimatedCostUsd: 0.01 },
    },
    anthropicGrant,
    anthropicTerms,
    anthropicTermsAsOf,
  ),
  compare: {
    model: "claude-opus-5-6",
    estimatedCostUsd: defaultRoutes["compare"]!.estimatedCostUsd,
    outputGrant: anthropicGrant,
    providerTerms: anthropicTerms,
    providerTermsAsOf: anthropicTermsAsOf,
  },
};

/** The openai adapter's default routes (design section 12): every 2D role. */
export const OPENAI_DEFAULT_ROUTES: Readonly<Record<string, Route>> = directRoutes(
  {
    image: { model: DEFAULT_OPENAI_IMAGE, estimatedCostUsd: 0 },
    edit: { model: DEFAULT_OPENAI_IMAGE, estimatedCostUsd: 0 },
    // gpt-6.1-terra: the gateway default's bound for the same model, which covers 16 images.
    vision: { model: "gpt-6.1-terra", estimatedCostUsd: 0.02 },
    planning: { model: "gpt-6.1-terra", estimatedCostUsd: 0.02 },
    decisions: { model: "gpt-6.1-terra", estimatedCostUsd: 0.02 },
  },
  openaiGrant,
  openaiTerms,
  openaiTermsAsOf,
);

/**
 * OpenRouter's terms: it claims no ownership of output,
 * which each model's own terms govern, and those terms apply beside its own.
 */
const openrouterTerms =
  "OpenRouter Terms of Service (updated 2026-08-31): ownership of output follows the model's own terms; every request sets provider.data_collection deny";
const openrouterTermsAsOf = "2026-12-16";

/** A core default's model by its OpenRouter id, where that differs from the gateway's. */
const OPENROUTER_MODELS: Readonly<Record<string, string>> = {
  // OpenRouter lists Gemini 3 Flash only as its preview, at the gateway's prices.
  "google/gemini-3-flash": "google/gemini-3-flash-preview",
};

/** The roles OpenRouter serves from the core defaults: every 2D role but video. */
const OPENROUTER_ROLES = new Set(["image", "edit", "vision", "planning", "decisions"]);

/**
 * A core default route as OpenRouter serves it: the same model (its OpenRouter id), grant
 * and estimate, with the model's terms and OpenRouter's. The gateway's provider options are not
 * carried: Google's options do not reach a model through OpenRouter's images API, which takes no
 * output format, thinking cap or mask, so a Gemini image route asks only its ratio and size tier,
 * stage removes a cut-out's background itself. The forecast is the gateway's: a call that thinks past
 * it settles at its reported cost, and the overrun holds paid runs only when it breaks a confirmed cap (`Caller`).
 */
function viaOpenRouter(route: Route): Route {
  const {
    providerOptions: _options,
    nativeAlpha: _alpha,
    providerTerms,
    providerTermsAsOf: _asOf,
    ...rest
  } = structuredClone(route);
  const vendor = /^(.*), via Vercel AI Gateway (\(as of [0-9-]+\))$/.exec(providerTerms ?? "");
  if (vendor === null) throw new Error(`no gateway terms to carry over: ${providerTerms}`);
  const gateway = rest.imageModel;
  return {
    ...rest,
    model: OPENROUTER_MODELS[route.model] ?? route.model,
    ...(gateway !== undefined && {
      // Its images API lists no 512 tier for the model: a size that small is asked at 1K.
      imageModel: { ...gateway, sizeTiers: gateway.sizeTiers.filter((t) => t.tier !== "512") },
      unstatedOutput: {
        ...rest.unstatedOutput,
        outputFormat:
          "OpenRouter's images API takes no output format for this model, which returns JPEG or PNG",
        background:
          "OpenRouter's images API is asked no background; stage removes a cut-out's background itself",
      },
    }),
    providerTerms: `${vendor[1]} ${vendor[2]}, via ${openrouterTerms}`,
    providerTermsAsOf: openrouterTermsAsOf,
  };
}

/**
 * The openrouter adapter's default routes: the core defaults of every role it serves, as
 * `viaOpenRouter` carries them, and audio on ByteDance Seed Audio 1.0. Seed Audio takes a free
 * prompt and no duration or seed, and makes at most 120 s at $0.0025 a second of output, so its
 * estimate is its longest clip. No terms specific to Seed Audio were found: OpenRouter leaves the
 * output's ownership to them and ByteDance's BytePlus terms claim none, so its grant is non-exclusive.
 */
export const OPENROUTER_DEFAULT_ROUTES: Readonly<Record<string, Route>> = {
  ...Object.fromEntries(
    Object.entries(defaultRoutes)
      .filter(([operation]) => OPENROUTER_ROLES.has(roleOf(operation) ?? ""))
      .map(([operation, route]) => [operation, viaOpenRouter(route)]),
  ),
  [AUDIO_OPERATION]: {
    model: "bytedance-seed/seed-audio-1-0",
    audioDuration: SEED_AUDIO,
    estimatedCostUsd: 0.3,
    supportsSeed: false,
    outputGrant: {
      license: "LicenseRef-bytedance-seed-api",
      plan: "api",
      commercial: true,
      relabel: true,
      exclusive: false,
    },
    providerTerms: `ByteDance Seed through OpenRouter (as of 2026-12-16): no terms specific to Seed Audio are published; BytePlus claims no ownership of output. Via ${openrouterTerms}`,
    providerTermsAsOf: openrouterTermsAsOf,
  },
};

/**
 * The openrouter adapter's routes by model beyond its defaults. Google's Lyria 4 makes full
 * music tracks, 45 s to 307 s, no seed, at $0.10 a song (GET /api/v1/models, `pricing.request`):
 * it serves `music` only. Google's Gemini API Additional Terms
 * claim no ownership of generated content but may make similar content for others, so the grant is
 * non-exclusive.
 */
export const OPENROUTER_MODEL_ROUTES: Readonly<Record<string, Route>> = {
  "google/lyria-4": {
    model: "google/lyria-4",
    estimatedCostUsd: 0.1,
    supportsSeed: false,
    audioModel: {
      kinds: ["music"],
      ...LYRIA_4,
      inputAudio: { minDurationS: 3, maxDurationS: 307 },
    },
    outputGrant: {
      license: "LicenseRef-google-api",
      plan: "api",
      commercial: true,
      relabel: true,
      exclusive: false,
    },
    providerTerms: `Google Gemini API Additional Terms of Service (effective 2026-03-23): Google claims no ownership of generated content and may generate similar content for others. Via ${openrouterTerms}`,
    providerTermsAsOf: "2026-12-17",
  },
};

/** Planning and paid calls must select the same model, including in the journal key. */
export function meshRoute(route: Route, triangles?: number): Route {
  const small = route.smallMesh;
  return small && triangles !== undefined && triangles <= small.maxTriangles
    ? { ...route, model: small.model }
    : route;
}
