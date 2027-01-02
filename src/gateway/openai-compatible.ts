import { EmptyImageError } from "./empty-image.ts";
import type { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type * as Ai from "ai";
import { providerFailure } from "./failure.ts";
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
import {
  decideStructured,
  visionOptions,
  jsonText,
  requestIdOf as requestId,
  userMessage,
} from "./structured.ts";

type Client = ReturnType<typeof createOpenAICompatible>;

/**
 * Any OpenAI-compatible endpoint (a local image or chat server, or a hosted one), through the AI
 * SDK's own OpenAI-compatible provider. Images through the images API, vision through chat
 * completions, typed decisions through structured output. The endpoint reports no cost, so each
 * call settles at its route's estimate.
 */
export class OpenAICompatibleProvider implements GenerationProvider {
  readonly billing: Billing;
  readonly #options: Parameters<typeof createOpenAICompatible>[0];
  #client: Client | undefined;

  constructor(options: {
    baseURL: string;
    apiKey?: string;
    billing: Omit<Billing, "hosts" | "readLimit">;
  }) {
    this.#options = {
      name: "openai-compatible",
      baseURL: options.baseURL,
      supportsStructuredOutputs: true,
      ...(options.apiKey !== undefined && { apiKey: options.apiKey }),
    };
    this.billing = { ...options.billing, hosts: [new URL(options.baseURL).host] };
  }

  /** The SDK is imported on first use, so a process that never calls the endpoint never loads it. */
  async #sdk(): Promise<{ client: Client; ai: typeof Ai }> {
    const [{ createOpenAICompatible }, ai] = await Promise.all([
      import("@ai-sdk/openai-compatible"),
      import("ai"),
    ]);
    this.#client ??= createOpenAICompatible(this.#options);
    return { client: this.#client, ai };
  }

  async #guard<T>(label: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (label === "image" && (await import("ai")).NoImageGeneratedError.isInstance(error))
        throw new EmptyImageError("openai-compatible image", {
          requestId: error.responses?.[0]?.headers?.["x-request-id"],
        });
      throw providerFailure("openai-compatible", label, error);
    }
  }

  async generateImage(req: ImageRequest): Promise<ImageResult> {
    const { client, ai } = await this.#sdk();
    const result = await this.#guard("image", () =>
      ai.generateImage({
        model: client.imageModel(req.model),
        // One request per reservation: an SDK retry would resend a paid call.
        maxRetries: 0,
        prompt:
          req.references.length === 0
            ? req.prompt
            : { text: req.prompt, images: req.references.map((r) => r.bytes) },
        ...(req.size !== undefined && { size: req.size as `${number}x${number}` }),
        ...(req.seed !== undefined && { seed: req.seed }),
        ...(req.providerOptions !== undefined && {
          providerOptions: req.providerOptions as Record<string, never>,
        }),
      }),
    );
    return {
      images: result.images.map((i) => ({ mediaType: i.mediaType, bytes: i.uint8Array })),
      ...requestId(result.responses[0]?.headers?.["x-request-id"]),
    };
  }

  async analyzeImages(req: VisionRequest): Promise<VisionResult> {
    const options = visionOptions(req, "openaiCompatible");
    const { client, ai } = await this.#sdk();
    const result = await this.#guard("vision", () =>
      ai.generateText({
        model: client.chatModel(req.model),
        maxRetries: 0,
        // `req.json` is not sent: a chat server need only take a JSON-schema response format
        // (docs/models.md), and one that refuses `json_object` would fail a call that worked.
        ...(req.responseSchema && { output: jsonText(ai.Output, req.responseSchema) }),
        messages: userMessage(req.prompt, req.images),
        ...(options !== undefined && {
          providerOptions: options as Record<string, never>,
        }),
        ...(req.maxOutputTokens !== undefined && { maxOutputTokens: req.maxOutputTokens }),
      }),
    );
    return {
      text: result.text,
      ...(result.finishReason === "length" && { finishReason: result.finishReason }),
      ...requestId(result.response.id),
    };
  }

  /** A typed decision through structured output (src/gateway/structured.ts). */
  async decide(req: DecisionRequest): Promise<DecisionResult> {
    const { client } = await this.#sdk();
    return decideStructured("openai-compatible", client.chatModel(req.model), req, (label, call) =>
      this.#guard(label, call),
    );
  }
}
