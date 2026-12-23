import { CloudflareProvider } from "./gateway/cloudflare.ts";
import { OPENROUTER_AUDIO_MODELS, OpenRouterProvider } from "./gateway/openrouter.ts";
import type { GenerationProvider } from "./gateway/provider.ts";
import { VercelGateway } from "./gateway/vercel.ts";
import { audioRequest, callMedia, imageRequest, visionRequest } from "./make-call.ts";
import { imageForecastUsd, languageImageSettings } from "./image-model.ts";
import { GATEWAY_MODEL_ROUTES, OPENROUTER_MODEL_ROUTES } from "./routes.ts";
import type { Answer, Context, PreparedCall } from "./make.ts";

export class CapRefused extends Error {}

export async function gatewayCall(call: PreparedCall, ctx: Context): Promise<Answer> {
  const { route, operation, prompt, seed, size, durationS, maxOutputTokens } = call;
  const { apiKey, accountId, baseURL, signal } = ctx;
  const send = ctx.fetch ?? fetch;
  // A redirect or an SDK retry must never turn one reservation into two POSTs.
  let submitted = false;
  const transport: typeof fetch = (input, init) => {
    signal.throwIfAborted();
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (method.toUpperCase() === "POST") {
      if (submitted) throw new Error("second submission refused");
      submitted = true;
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
  switch (operation) {
    case "custom":
      throw new Error("custom output requires a provider");
    case "image": {
      const imageModel = (
        route.gateway === "vercel"
          ? GATEWAY_MODEL_ROUTES
          : route.gateway === "openrouter"
            ? OPENROUTER_MODEL_ROUTES
            : undefined
      )?.[model]?.imageModel;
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
      const request = imageRequest({ ...common, references, seed, size, languageImage });
      reserve((await provider.estimate?.(request, operation)) ?? route.maxCostUsd);
      const result = await callMedia(provider, operation, request);
      return { ...result, media: result.images[0] };
    }
    case "audio": {
      const request = audioRequest({ ...common, seed, durationS });
      const price = route.gateway === "openrouter" ? OPENROUTER_AUDIO_MODELS[model] : undefined;
      reserve(
        price
          ? price.endpoint === "speech"
            ? price.maxS * price.usdPerSecond
            : price.usdPerSong
          : ((await provider.estimate?.(request, operation)) ?? route.maxCostUsd),
      );
      const result = await callMedia(provider, operation, request, call.kind);
      return { ...result, media: result.audio };
    }
    case "vision": {
      const request = visionRequest({ ...common, images: references, maxOutputTokens });
      reserve((await provider.estimate?.(request, operation)) ?? route.maxCostUsd);
      return callMedia(provider, operation, request);
    }
  }
}
