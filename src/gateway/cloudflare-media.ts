import { ELEVEN_SOUND, fitsDuration, LYRIA_4 } from "../audio/duration.ts";
import { mp3Signature } from "../audio/mp3.ts";
import { ProviderError } from "../errors.ts";
import { imageForecastUsd, languageImageSettings } from "../image-model.ts";
import { sniffMediaType } from "../request.ts";
import {
  AUDIO_OPERATION,
  defaultRoutes,
  GATEWAY_MODEL_ROUTES,
  OPENROUTER_MODEL_ROUTES,
  roleOf,
  VIDEO_OPERATION,
} from "../routes.ts";
import type { Route } from "../routes.ts";
import type { CloudflareRun } from "./cloudflare.ts";
import type {
  AudioRequest,
  AudioResult,
  ImageInput,
  ImageRequest,
  ImageResult,
  ProviderResult,
  VideoRequest,
  VideoResult,
} from "./provider.ts";

// The download origins in Cloudflare's catalog examples. No signed URL or token goes in an error.
export const MEDIA_HOSTS = [
  "examples.aig.cloudflare.com",
  "pub-04a6d208d361438ea01b797e6973bd19.r2.dev",
];

export const NANO = "google/nano-banana-3";
export const RMBG = "bria/rmbg-3.0";
const SOUND = "elevenlabs/eleven-text-to-sound-v3";
export const LYRIA = "google/lyria-4";
const KLING = "klingai/kling-v4";
const SOUND_SECOND = 0.002;
const VIDEO_SECOND = 0.157;
const asOf = "2026-12-22";
const terms = (vendor: string) => ({
  providerTerms: `${vendor} via Cloudflare AI Gateway Unified Billing. Cloudflare's AI terms and the model provider's terms apply.`,
  providerTermsAsOf: asOf,
});

// The catalog prices the same Nano Banana 3 tokens as the core route, starting at 1K.
const nano = GATEWAY_MODEL_ROUTES["google/gemini-nano-banana-3"]!;
const imageModel = {
  ...nano.imageModel!,
  sizeTiers: nano.imageModel!.sizeTiers.filter(({ tier }) => tier !== "512"),
};

function imageRoute(route: Route): Route {
  return {
    model: NANO,
    imageModel,
    supportsSeed: false,
    estimatedCostUsd: route.estimatedCostUsd,
    ...(route.size && { size: route.size }),
    ...(route.styleReferences && { styleReferences: route.styleReferences }),
    outputGrant: nano.outputGrant!,
    unstatedOutput: {
      quality: "Nano Banana 3 uses its resolution tier for detail",
      background: "stage removes the background from cut-outs",
      outputFormat: "Cloudflare sends a fixed PNG format in the catalog input",
    },
    ...terms("Google Gemini API"),
  };
}

export const MEDIA_DEFAULT_ROUTES: Readonly<Record<string, Route>> = {
  ...Object.fromEntries(
    Object.entries(defaultRoutes)
      .filter(([op]) => roleOf(op) === "image" || roleOf(op) === "edit")
      .map(([op, r]) => [op, imageRoute(r)]),
  ),
  [AUDIO_OPERATION]: {
    model: SOUND,
    estimatedCostUsd: ELEVEN_SOUND.maxDurationS * SOUND_SECOND,
    supportsSeed: false,
    audioModel: { kinds: ["sfx", "ambience"], ...ELEVEN_SOUND },
    outputGrant: {
      license: "LicenseRef-elevenlabs-cloudflare",
      plan: "unified",
      commercial: false,
      relabel: false,
      exclusive: false,
    },
    ...terms("ElevenLabs Sound Effects (rights tier unverified)"),
  },
  [VIDEO_OPERATION]: {
    model: KLING,
    estimatedCostUsd: 5 * VIDEO_SECOND,
    supportsSeed: false,
    outputGrant: defaultRoutes[VIDEO_OPERATION]!.outputGrant!,
    ...terms("Kling AI API"),
  },
};

export const MEDIA_MODEL_ROUTES: Readonly<Record<string, Route>> = {
  [NANO]: imageRoute(nano),
  [RMBG]: {
    model: RMBG,
    estimatedCostUsd: 0.018,
    supportsSeed: false,
    outputGrant: {
      license: "LicenseRef-bria-cloudflare",
      plan: "unified",
      commercial: false,
      relabel: false,
    },
    ...terms("Bria RMBG (rights tier unverified)"),
  },
  [LYRIA]: {
    ...OPENROUTER_MODEL_ROUTES[LYRIA]!,
    ...terms("Google Gemini API"),
  },
};

const dataUri = (file: ImageInput) =>
  `data:${file.mediaType};base64,${Buffer.from(file.bytes).toString("base64")}`;

function imageSettings(request: ImageRequest) {
  const settings =
    request.languageImage ??
    languageImageSettings(NANO, imageModel, request.size, request.providerOptions);
  if ("refused" in settings) throw new ProviderError(`Cloudflare: ${settings.refused}`);
  return "settings" in settings ? settings.settings : settings;
}

function audioEstimate(request: AudioRequest): number {
  const seconds = request.durationS;
  if (request.model === SOUND) {
    if (request.inputAudio?.length)
      throw new ProviderError("Cloudflare sound effects take no input audio");
    if (seconds !== undefined && !fitsDuration(seconds, ELEVEN_SOUND))
      throw new ProviderError(
        `Cloudflare sound effects take ${ELEVEN_SOUND.minDurationS} to ${ELEVEN_SOUND.maxDurationS} seconds`,
      );
    return (seconds ?? ELEVEN_SOUND.maxDurationS) * SOUND_SECOND;
  }
  if (request.model !== LYRIA)
    throw new ProviderError(`Cloudflare: unsupported audio model ${request.model}`);
  if (request.promptInfluence !== undefined)
    throw new ProviderError("Cloudflare Lyria takes no prompt influence");
  if (seconds !== undefined && !fitsDuration(seconds, LYRIA_4))
    throw new ProviderError(
      `Cloudflare Lyria takes ${LYRIA_4.minDurationS} to ${LYRIA_4.maxDurationS} seconds`,
    );
  if (
    (request.inputAudio?.length ?? 0) > 1 ||
    (request.inputAudio?.[0] && dataUri(request.inputAudio[0]).length > 19_000_000)
  )
    throw new ProviderError(
      "Cloudflare Lyria takes one input audio data URI up to 19 million characters",
    );
  return MEDIA_MODEL_ROUTES[LYRIA]!.estimatedCostUsd;
}

export function estimateMedia(
  request: ImageRequest | AudioRequest | VideoRequest,
  kind: "image" | "audio" | "video",
): number {
  if (request.seed !== undefined)
    throw new ProviderError(`Cloudflare: ${request.model} takes no seed`);
  if (kind === "audio") return audioEstimate(request as AudioRequest);
  if (kind === "video") {
    const seconds = (request as VideoRequest).durationS ?? 5;
    if (request.model !== KLING || !Number.isInteger(seconds) || seconds < 3 || seconds > 30)
      throw new ProviderError(
        `Cloudflare video requires ${KLING} and a duration of 3 to 30 whole seconds`,
      );
    return seconds * VIDEO_SECOND;
  }
  const image = request as ImageRequest;
  if (image.mask) throw new ProviderError("Cloudflare: masked edits are unavailable");
  if (request.model === RMBG) {
    if (image.prompt !== "remove background")
      throw new ProviderError('Cloudflare Bria requires the prompt "remove background"');
    if (image.references.length !== 1)
      throw new ProviderError("Cloudflare background removal requires exactly one image");
    return MEDIA_MODEL_ROUTES[RMBG]!.estimatedCostUsd;
  }
  if (request.model !== NANO)
    throw new ProviderError(`Cloudflare: unsupported image model ${request.model}`);
  if (image.references.length > imageModel.maxReferences)
    throw new ProviderError("Cloudflare Nano Banana 3 takes at most 14 reference images");
  const { imageSize } = imageSettings(image);
  return imageForecastUsd(imageModel, {
    promptBytes: Buffer.byteLength(image.prompt),
    references: image.references.length,
    ...(imageSize && { imageSize }),
  });
}

async function output(
  result: unknown,
  field: "image" | "audio" | "video",
  metadata: ProviderResult,
  fetchMedia: typeof fetch,
): Promise<ImageInput> {
  const value = (result as Record<string, unknown> | null)?.[field];
  const invalid = () => new ProviderError(`Cloudflare returned no usable ${field}`, metadata);
  if (typeof value !== "string") throw invalid();
  let bytes: Uint8Array;
  const inline = /^data:([\w.+-]+\/[\w.+-]+);base64,/.exec(value);
  let mediaType = inline?.[1];
  if (inline) bytes = Buffer.from(value.slice(inline[0].length), "base64");
  else {
    const url = URL.parse(value);
    if (
      !url ||
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !(MEDIA_HOSTS.includes(url.host) || url.host === "api.cloudflare.com")
    )
      throw invalid();
    try {
      const response = await fetchMedia(url, {
        redirect: "error",
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) throw invalid();
      bytes = new Uint8Array(await response.arrayBuffer());
      mediaType = response.headers.get("content-type")?.split(";")[0]?.toLowerCase();
    } catch {
      throw new ProviderError(`Cloudflare ${field} download failed`, metadata);
    }
  }
  if (!mediaType || mediaType === "application/octet-stream")
    mediaType =
      field === "audio" && mp3Signature(bytes)
        ? "audio/mpeg"
        : field === "video"
          ? "video/mp4"
          : sniffMediaType(bytes);
  if (!bytes.length || !mediaType.startsWith(`${field}/`)) throw invalid();
  return { bytes, mediaType };
}

export async function generateImage(
  request: ImageRequest,
  run: CloudflareRun,
  fetchMedia: typeof fetch,
): Promise<ImageResult> {
  const estimateUsd = estimateMedia(request, "image");
  const settings = request.model === NANO ? imageSettings(request) : undefined;
  const input =
    settings === undefined
      ? { image: dataUri(request.references[0]!) }
      : {
          prompt: request.prompt,
          ...(request.references.length && { image_input: request.references.map(dataUri) }),
          aspect_ratio: settings.aspectRatio ?? "1:1",
          resolution: settings.imageSize ?? "1K",
          output_format: "png",
        };
  const { result, metadata } = await run(request.model, input);
  const tokens = metadata.tokens;
  if (
    settings &&
    metadata.costUsd === undefined &&
    tokens?.input !== undefined &&
    tokens.output !== undefined
  ) {
    const imageUsd = imageModel.sizeTiers.find((t) => t.tier === settings.imageSize)?.usd ?? 0.0336;
    // The returned total includes the image tokens, billed at $30 per million.
    metadata.costUsd =
      imageUsd +
      (tokens.input * 1.5 + Math.max(0, tokens.output - (imageUsd * 1e6) / 30) * 7.5) / 1e6;
  }
  return {
    ...metadata,
    estimateUsd,
    images: [await output(result, "image", metadata, fetchMedia)],
  };
}

export async function generateAudio(
  request: AudioRequest,
  run: CloudflareRun,
  fetchMedia: typeof fetch,
): Promise<AudioResult> {
  const estimateUsd = estimateMedia(request, "audio");
  const audio = request.inputAudio?.[0];
  const input =
    request.model === SOUND
      ? {
          text: request.prompt,
          duration_seconds: request.durationS ?? ELEVEN_SOUND.maxDurationS,
          output_format: "mp3_44100_128",
          ...(request.promptInfluence !== undefined && {
            prompt_influence: request.promptInfluence,
          }),
        }
      : { prompt: request.prompt, ...(audio && { audio: dataUri(audio) }) };
  const { result, metadata } = await run(request.model, input);
  return { ...metadata, estimateUsd, audio: await output(result, "audio", metadata, fetchMedia) };
}

export async function generateVideo(
  request: VideoRequest,
  run: CloudflareRun,
  fetchMedia: typeof fetch,
): Promise<VideoResult> {
  const estimateUsd = estimateMedia(request, "video");
  const { result, metadata } = await run(request.model, {
    prompt: request.prompt,
    first_frame: dataUri(request.firstFrame),
    ...(request.lastFrame && { last_frame: dataUri(request.lastFrame) }),
    duration: request.durationS ?? 5,
    aspect_ratio: request.aspectRatio ?? "16:9",
    resolution: "720p",
  });
  return { ...metadata, estimateUsd, video: await output(result, "video", metadata, fetchMedia) };
}
