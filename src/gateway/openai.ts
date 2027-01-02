import { EmptyImageError } from "./empty-image.ts";
import type { createOpenAI } from "@ai-sdk/openai";
import { withoutAuthorization } from "./proxy.ts";
import { ProviderError } from "../errors.ts";
import { providerFailure } from "./failure.ts";
import { reportedImageSettings } from "./provider.ts";
import type {
  Billing,
  DecisionRequest,
  DecisionResult,
  GenerationProvider,
  ImageRequest,
  ImageResult,
  VisionRequest,
  VisionResult,
} from "./provider.ts";
import { decodeImage, createRaster, encodeModelPng, setPixel } from "../image/raster.ts";
import { maskInside } from "../regions.ts";
import {
  decideStructured,
  visionOptions,
  jsonText,
  requestIdOf,
  userMessage,
} from "./structured.ts";

/** OpenAI's API, at the SDK's own path; settings may not change it. */
export const OPENAI_BASE_URL = "https://api.openai.com/v1";

/**
 * Converts a mask in Assetgrove's convention (opaque, light pixels are the region) to OpenAI's:
 * the region is transparent, which the model edits, and everything else is opaque.
 */
export function openAiMask(bytes: Uint8Array): Uint8Array {
  const mask = decodeImage(bytes);
  const out = createRaster(mask.width, mask.height);
  for (let y = 0; y < mask.height; y++)
    for (let x = 0; x < mask.width; x++)
      setPixel(out, x, y, maskInside(mask, x, y) ? [0, 0, 0, 0] : [0, 0, 0, 255]);
  return encodeModelPng(out);
}

type Client = ReturnType<typeof createOpenAI>;

/**
 * OpenAI's API through the AI SDK's `@ai-sdk/openai` provider: images (with references, an edit)
 * through the images API, vision and planning through the responses API, typed decisions through
 * structured output. The key is passed with the fixed endpoint, so `OPENAI_BASE_URL` and
 * `OPENAI_API_KEY` of the environment never apply on their own. An ordinary key reports no cost,
 * so each call settles at its route's estimate. A quota 429 is `cap_refused` (src/gateway/failure.ts).
 */
export class OpenAIProvider implements GenerationProvider {
  readonly billing: Billing;
  readonly #apiKey: string | undefined;
  /** The entry's `keyAttached`: no key is held or sent; the platform's proxy attaches it. */
  readonly #keyAttached: boolean;
  #client: Client | undefined;
  readonly #keyEnv: string;

  constructor(options: {
    apiKey: string | undefined;
    keyAttached?: boolean;
    keyEnv?: string;
    billing: Omit<Billing, "hosts" | "readLimit">;
  }) {
    this.#keyEnv = options.keyEnv ?? "OPENAI_API_KEY";
    this.#keyAttached = options.keyAttached === true;
    this.#apiKey = this.#keyAttached || options.apiKey === "" ? undefined : options.apiKey;
    this.billing = { ...options.billing, hosts: [new URL(OPENAI_BASE_URL).host] };
  }

  /** The SDK is imported on first use, so a process that never calls OpenAI never loads it. */
  async #clientFor(label: string): Promise<Client> {
    if (this.#apiKey === undefined && !this.#keyAttached)
      throw new ProviderError(
        `openai ${label}: ${this.#keyEnv} is not set; the OpenAI key must come from the environment, or the platform attaches it (keyAttached)`,
      );
    if (this.#client === undefined) {
      const { createOpenAI } = await import("@ai-sdk/openai");
      this.#client ??= this.#keyAttached
        ? // The SDK insists on a key; this stand-in is stripped from every request before it leaves.
          createOpenAI({
            apiKey: "attached",
            baseURL: OPENAI_BASE_URL,
            fetch: withoutAuthorization,
          })
        : createOpenAI({ apiKey: this.#apiKey, baseURL: OPENAI_BASE_URL });
    }
    return this.#client;
  }

  async #guard<T>(label: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (label === "image" && (await import("ai")).NoImageGeneratedError.isInstance(error))
        throw new EmptyImageError("openai image", {
          requestId: error.responses?.[0]?.headers?.["x-request-id"],
        });
      throw providerFailure("openai", label, error);
    }
  }

  async generateImage(req: ImageRequest): Promise<ImageResult> {
    const model = (await this.#clientFor("image")).image(req.model);
    const { generateImage } = await import("ai");
    const result = await this.#guard("image", () =>
      generateImage({
        model,
        // One request per reservation: an SDK retry would resend a paid call.
        maxRetries: 0,
        prompt:
          req.references.length === 0 && req.mask === undefined
            ? req.prompt
            : {
                text: req.prompt,
                images: req.references.map((r) => r.bytes),
                ...(req.mask !== undefined && { mask: openAiMask(req.mask.bytes) }),
              },
        ...(req.size !== undefined && { size: req.size as `${number}x${number}` }),
        ...(req.seed !== undefined && { seed: req.seed }),
        ...(req.providerOptions !== undefined && {
          providerOptions: req.providerOptions as Record<string, never>,
        }),
      }),
    );
    const reported = reportedImageSettings(result.providerMetadata);
    return {
      images: result.images.map((i) => ({ mediaType: i.mediaType, bytes: i.uint8Array })),
      ...requestIdOf(result.responses[0]?.headers?.["x-request-id"]),
      ...(reported !== undefined && { reported }),
    };
  }

  async analyzeImages(req: VisionRequest): Promise<VisionResult> {
    const options = visionOptions(req, "openai");
    const model = (await this.#clientFor("vision"))(req.model);
    const { generateText, Output } = await import("ai");
    const result = await this.#guard("vision", () =>
      generateText({
        model,
        ...(req.json && { output: jsonText(Output, req.responseSchema) }),
        messages: userMessage(req.prompt, req.images),
        maxRetries: 0,
        ...(options !== undefined && {
          providerOptions: options as Record<string, never>,
        }),
        ...(req.maxOutputTokens !== undefined && { maxOutputTokens: req.maxOutputTokens }),
      }),
    );
    return {
      text: result.text,
      ...(result.finishReason === "length" && { finishReason: result.finishReason }),
      ...requestIdOf(result.response.headers?.["x-request-id"], result.response.id),
    };
  }

  /** A typed decision through structured output (src/gateway/structured.ts). */
  async decide(req: DecisionRequest): Promise<DecisionResult> {
    const model = (await this.#clientFor("decide"))(req.model);
    return decideStructured(
      "openai",
      model,
      req,
      (label, call) => this.#guard(label, call),
      "x-request-id",
    );
  }
}
