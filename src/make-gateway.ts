import { CloudflareProvider } from "./gateway/cloudflare.ts";
import { OPENROUTER_AUDIO_MODELS, OpenRouterProvider } from "./gateway/openrouter.ts";
import type { GenerationProvider } from "./gateway/provider.ts";
import { checkLineViaVercel, VercelGateway } from "./gateway/vercel.ts";
import { audioRequest, callMedia, imageRequest, visionRequest } from "./make-call.ts";
import { imageForecastUsd, languageImageSettings } from "./image-model.ts";
import { OPENAI_IMAGE_OUTPUT, OPENAI_IMAGE_PRICES } from "./openai-image.ts";
import { imagePricingForecastUsd } from "./image-output.ts";
import {
  GATEWAY_DEFAULT_ROUTES,
  GATEWAY_MODEL_ROUTES,
  OPENROUTER_DEFAULT_ROUTES,
  OPENROUTER_MODEL_ROUTES,
  visionForecastUsd,
} from "./routes.ts";
import type { Answer, Context, PreparedCall } from "./make.ts";

export class CapRefused extends Error {}

export function canonicalModel(name: string): string {
  const model = name.trim();
  switch (model) {
    case "google/nano-banana-3":
      return "google/gemini-nano-banana-3";
    case "google/gemini-3-flash-preview":
      return "google/gemini-3-flash";
    default:
      return OPENAI_IMAGE_PRICES.has(model) ? `openai/${model}` : model;
  }
}

export async function gatewayCall(
  call: PreparedCall,
  ctx: Context,
  submission: { submitted: boolean },
): Promise<Answer> {
  const { route, operation, prompt, seed, size, durationS, maxOutputTokens } = call;
  const { apiKey, accountId, baseURL, signal } = ctx;
  const send = ctx.fetch ?? fetch;
  // A redirect or an SDK retry must never turn one reservation into two POSTs.
  const transport: typeof fetch = (input, init) => {
    signal.throwIfAborted();
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (method.toUpperCase() === "POST") {
      if (submission.submitted) throw new Error("second submission refused");
      submission.submitted = true;
    }
    const existing = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    return send(input, {
      ...init,
      redirect: "error",
      signal: existing ? AbortSignal.any([signal, existing]) : signal,
    });
  };
  const options = { apiKey, fetch: transport, quiet: true };
  let provider: GenerationProvider;
  switch (route.gateway) {
    case "vercel":
      provider = new VercelGateway({ ...options, baseURL });
      break;
    case "openrouter":
      provider = new OpenRouterProvider(options);
      break;
    case "cloudflare":
      provider = new CloudflareProvider({ ...options, accountId });
      break;
    default:
      throw new Error("unknown gateway");
  }
  const model = route.model;
  const common = {
    model,
    prompt,
    ...(route.gateway === "openrouter" && {
      providerOptions: { openrouter: { provider: { allow_fallbacks: false } } },
    }),
  };
  const references = [...call.references];
  function reserve(estimate: number) {
    if (!Number.isFinite(estimate) || estimate > route.maxCostUsd) throw new CapRefused();
    signal.throwIfAborted();
  }
  async function checkEstimate(...args: Parameters<NonNullable<GenerationProvider["estimate"]>>) {
    const estimate = await provider.estimate?.(...args);
    if (estimate !== undefined) reserve(estimate);
    signal.throwIfAborted();
  }
  switch (operation) {
    case "custom":
      throw new Error("custom output requires a provider");
    case "image": {
      const imageModel =
        route.gateway === "vercel"
          ? GATEWAY_MODEL_ROUTES[model]?.imageModel
          : route.gateway === "openrouter"
            ? (OPENROUTER_MODEL_ROUTES[model]?.imageModel ??
              Object.values(OPENROUTER_DEFAULT_ROUTES).find(
                (r) => r.model === model && r.imageModel,
              )?.imageModel)
            : undefined;
      const canonical = canonicalModel(model);
      const image = GATEWAY_MODEL_ROUTES[canonical];
      const pricing = image?.imagePricing;
      const outputSize = size ?? (pricing && image?.size);
      const openai = {
        ...OPENAI_IMAGE_OUTPUT.openai,
        quality: route.quality ?? OPENAI_IMAGE_OUTPUT.openai.quality,
        outputFormat: route.outputFormat ?? OPENAI_IMAGE_OUTPUT.openai.outputFormat,
        ...(route.complexity !== undefined && { complexity: route.complexity }),
      };
      if (pricing) {
        if (references.length > pricing.maxReferences) throw new Error("too many references");
        reserve(
          imagePricingForecastUsd(pricing, {
            promptBytes: Buffer.byteLength(prompt),
            references: references.length,
            size: outputSize,
            // Only Vercel forwards the OpenAI quality option.
            ...(route.gateway === "vercel" && { quality: openai.quality }),
          }),
        );
      }
      let languageImage;
      if (imageModel) {
        const settings = languageImageSettings(model, imageModel, size);
        if ("refused" in settings || references.length > imageModel.maxReferences)
          throw new Error("unsupported image settings");
        languageImage = settings.settings;
        reserve(
          imageForecastUsd(imageModel, {
            promptBytes: Buffer.byteLength(prompt),
            references: references.length,
            imageSize: languageImage.imageSize,
          }),
        );
      }
      const request = imageRequest({
        ...common,
        references,
        seed,
        size: outputSize,
        languageImage,
        ...(pricing && {
          model: canonical,
          providerOptions: {
            ...common.providerOptions,
            ...image?.providerOptions,
            ...(route.gateway === "vercel" && { openai }),
          },
        }),
      });
      await checkEstimate(request, operation);
      const result = await callMedia(provider, operation, request);
      return { ...result, media: result.images[0] };
    }
    case "audio": {
      if (call.voice) {
        if (!provider.generateSpeech) throw new Error("speech unavailable");
        const result = await provider.generateSpeech({
          model,
          prompt,
          voice: call.voice,
          delivery: call.delivery,
          language: call.language,
        });
        return { ...result, media: result.audio };
      }
      const request = audioRequest({ ...common, seed, durationS });
      const price = route.gateway === "openrouter" ? OPENROUTER_AUDIO_MODELS[model] : undefined;
      if (price)
        reserve(price.endpoint === "speech" ? price.maxS * price.usdPerSecond : price.usdPerSong);
      await checkEstimate(request, operation);
      const result = await callMedia(provider, operation, request, call.kind);
      return { ...result, media: result.audio };
    }
    case "vision": {
      const vision =
        route.gateway === "openrouter"
          ? OPENROUTER_DEFAULT_ROUTES["vision"]
          : GATEWAY_DEFAULT_ROUTES["vision"];
      if (vision && canonicalModel(model) === canonicalModel(vision.model)) {
        reserve(
          visionForecastUsd(vision, {
            promptBytes: Buffer.byteLength(prompt),
            images: references.length,
            maxOutputTokens: maxOutputTokens!,
          }) ?? vision.estimatedCostUsd,
        );
      }
      const request = visionRequest({
        ...common,
        images: references,
        maxOutputTokens,
        reasoning: call.reasoning,
      });
      await checkEstimate(request, operation);
      if (call.kind === "transcribe") {
        if (!apiKey || route.gateway !== "vercel") throw new Error("invalid speech route");
        return checkLineViaVercel(request, transport, apiKey, baseURL);
      }
      return callMedia(provider, operation, request);
    }
  }
}
