import { EmptyImageError, pictureRefused } from "./empty-image.ts";
import { speechForecastUsd } from "../speech.ts";
import { z } from "zod";
import { ProviderError } from "../errors.ts";
import { OPERATION_ROLES, type Route, tokenCostUsd, visionForecastUsd } from "../routes.ts";
import {
  LYRIA,
  NANO,
  RMBG,
  MEDIA_DEFAULT_ROUTES,
  MEDIA_HOSTS,
  MEDIA_MODEL_ROUTES,
  estimateMedia,
  nanoCostUsd,
  generateAudio,
  generateImage,
  generateVideo,
} from "./cloudflare-media.ts";
import { failureFacts, isTransportTimeout, providerFailure } from "./failure.ts";
import type {
  AudioRequest,
  SpeechRequest,
  AudioResult,
  Billing,
  CallKind,
  CallTypes,
  DecisionAnswer,
  DecisionRequest,
  DecisionResult,
  GenerationProvider,
  ImageRequest,
  ProviderResult,
  VideoRequest,
  VisionRequest,
  VisionResult,
} from "./provider.ts";
import { requestIdOf } from "./structured.ts";

export const CLOUDFLARE_BASE_URL = "https://api.cloudflare.com/client/v4";
const CHAT = "openai/gpt-6-luna";
const JEV = "typesafe/jev";

// Cloudflare catalog, 2026-12-22. Jev bills only input, up to its 32K context.

const jevPrice = 0.042;
const chat: Route = {
  model: CHAT,
  // Sixteen identity-cast images at long rates cost $0.32 before prompt and output.
  estimatedCostUsd: 0.4,
  // Luna, 2026-12-27. Allow 1.5 tokens per 32px patch at 8192² plus framing.
  // Without a published tier boundary use long rates beyond the largest measured short prompt.
  tokenPricing: {
    inputUsdPerMillion: 0.1,
    outputUsdPerMillion: 0.5,
    imageTokens: 100_000,
    longContext: { above: 4929, inputUsdPerMillion: 0.2, outputUsdPerMillion: 0.75 },
  },
  outputGrant: { license: "LicenseRef-openai-api", plan: "api", commercial: true, relabel: true },
  providerTerms: "OpenAI Services Agreement and Usage Policies via Cloudflare AI Gateway",
  providerTermsAsOf: "2026-12-22",
};
const jev: Route = {
  model: JEV,
  estimatedCostUsd: (32000 * jevPrice) / 1e6,
  outputGrant: {
    license: "LicenseRef-typesafe-api",
    plan: "api",
    commercial: false,
    relabel: false,
  },
  providerTerms: "TypeSafe Jev via Cloudflare AI Gateway. No commercial grant assumed.",
  providerTermsAsOf: "2026-12-22",
};

export const CLOUDFLARE_DEFAULT_ROUTES: Readonly<Record<string, Route>> = {
  ...MEDIA_DEFAULT_ROUTES,
  ...Object.fromEntries(
    Object.entries(OPERATION_ROLES)
      .filter(([, role]) => role === "vision" || role === "planning" || role === "decisions")
      .map(([operation, role]) => [operation, role === "decisions" ? jev : chat]),
  ),
};
export const CLOUDFLARE_MODEL_ROUTES: Readonly<Record<string, Route>> = {
  ...MEDIA_MODEL_ROUTES,
  [CHAT]: chat,
  [JEV]: jev,
};

export type CloudflareRun = (
  model: string,
  input: Record<string, unknown>,
) => Promise<{ result: unknown; metadata: ProviderResult }>;

// Keep transport failures classifiable without exposing fetch messages or the response body.
function catalogFailure(error: unknown, preflight = false): ProviderError {
  const response = error instanceof Response ? error : undefined;
  const timeout =
    isTransportTimeout(error) ||
    (error instanceof Error && /timed? ?out|ETIMEDOUT/i.test(error.message));
  const delay = response && failureFacts(response).retryAfterMs;
  return new ProviderError("cloudflare: catalog request failed", {
    ...(timeout && { providerCode: "timeout" }),
    ...(response && { status: response.status }),
    ...(delay !== undefined && { retryAfterMs: delay }),
    ...(preflight && { costUsd: 0 }),
  });
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function amount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function usageOf(
  model: string,
  usage: Record<string, unknown>,
  resolution: unknown,
): Partial<ProviderResult> {
  const input = amount(usage.prompt_tokens ?? usage.input_tokens);
  const output = amount(usage.completion_tokens ?? usage.output_tokens);
  const cached = Math.min(
    input ?? 0,
    amount(
      record(usage.prompt_tokens_details ?? usage.input_tokens_details).cached_tokens ??
        usage.cached_input_tokens,
    ) ?? 0,
  );
  let costUsd = amount(usage.cost_usd) ?? amount(usage.cost);
  if (input !== undefined && costUsd === undefined) {
    if (model === NANO && output !== undefined) costUsd = nanoCostUsd(resolution, input, output);
    if (model === JEV) costUsd = ((input - cached) * jevPrice) / 1e6;
    if (model === CHAT && output !== undefined) {
      costUsd = tokenCostUsd(chat.tokenPricing!, input, output);
    }
  }
  return {
    ...(input !== undefined || output !== undefined ? { tokens: { input, output } } : {}),
    ...(costUsd !== undefined && { costUsd }),
  };
}

function requireModel(kind: string, model: string, expected: string) {
  if (model !== expected)
    throw new ProviderError(`cloudflare ${kind}: unsupported model ${model}. Use ${expected}.`);
}

const chatReply = z.object({
  choices: z.array(
    z.object({
      finish_reason: z.string().nullish(),
      message: z.object({ content: z.string().nullish() }),
    }),
  ),
});
const probabilities = z.record(z.string(), z.number()).optional();
const decisionReply = z.object({
  answers: z.object({
    answer: z.discriminatedUnion("type", [
      z.object({ type: z.literal("noul"), noul: z.number().min(0).max(1) }),
      z.object({
        type: z.literal("choice"),
        choice: z.string(),
        probabilities,
        confidence: z.number().optional(),
      }),
      z.object({
        type: z.literal("score"),
        score: z.number(),
        probabilities,
        confidence: z.number().optional(),
      }),
    ]),
  }),
});

interface CloudflareOptions {
  apiKey?: string;
  keyEnv?: string;
  accountId?: string;
  accountIdEnv?: string;
  fetch?: typeof fetch;
  billing?: Partial<Billing>;
}

export class CloudflareProvider implements GenerationProvider {
  readonly billing: Billing;
  readonly #options: CloudflareOptions;
  readonly #fetch: typeof fetch;

  constructor(options: CloudflareOptions) {
    this.#options = options;
    this.#fetch = options.fetch ?? fetch;
    this.billing = {
      adapter: "cloudflare",
      providerId: "cloudflare",
      paid: true,
      settle: "reported",
      reconcile: "unavailable",
      hosts: [new URL(CLOUDFLARE_BASE_URL).host, ...MEDIA_HOSTS],
      ...options.billing,
    };
  }

  #run: CloudflareRun = async (model, input) => {
    const { apiKey, accountId, keyEnv, accountIdEnv } = this.#options;
    if (!apiKey)
      throw new ProviderError(`cloudflare: ${keyEnv ?? "CLOUDFLARE_API_TOKEN"} is not set`);
    if (!accountId || !/^[a-zA-Z0-9_-]+$/.test(accountId))
      throw new ProviderError(
        `cloudflare: ${accountIdEnv ?? "CLOUDFLARE_ACCOUNT_ID"} is missing or invalid`,
      );
    const account = `${CLOUDFLARE_BASE_URL}/accounts/${accountId}`;
    const authorization = `Bearer ${apiKey}`;
    // Catalog models ignore cf-aig-zdr. Check the default gateway before sending any input.
    if (model === JEV || model === LYRIA) {
      const gateway = await this.#fetch(`${account}/ai-gateway/gateways/default`, {
        method: "GET",
        headers: { authorization },
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      })
        .then(async (response) => {
          if (response.status === 408 || response.status === 429 || response.status >= 500)
            throw catalogFailure(response, true);
          return response.ok ? record(await response.json()) : undefined;
        })
        .catch((error) => {
          if (error instanceof ProviderError) throw error;
          const failure = catalogFailure(error, true);
          if (failure.providerCode) throw failure;
          return undefined;
        });
      if (!gateway || gateway.success === false || record(gateway.result).zdr !== true)
        throw new ProviderError(
          `cloudflare ${model}: enable Zero Data Retention on the default gateway and grant the token AI Gateway Read access`,
          { costUsd: 0 },
        );
    }
    const response = await this.#fetch(`${account}/ai/run`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(600_000),
      headers: {
        authorization,
        "content-type": "application/json",
        "cf-aig-collect-log": "false",
      },
      body: JSON.stringify({ model, input }),
    }).catch((error) => {
      throw catalogFailure(error);
    });
    if (
      model === "@cf/deepgram/aura-2-en" &&
      response.ok &&
      !response.headers.get("content-type")?.includes("json")
    ) {
      return {
        result: new Uint8Array(await response.arrayBuffer()),
        metadata: requestIdOf(response.headers.get("cf-aig-log-id")),
      };
    }
    const json: unknown = await response.json().catch((error) => {
      if (response.ok && !(error instanceof SyntaxError)) throw catalogFailure(error);
      return undefined;
    });
    const body = record(json);
    const result = Object.hasOwn(body, "result") ? body.result : json;
    const raw = record(result);
    const id = requestIdOf(response.headers.get("cf-aig-log-id"), raw.id, body.id);
    if (!response.ok || body.success === false) {
      const error = record(Array.isArray(body.errors) ? body.errors[0] : body.error);
      throw providerFailure(
        "cloudflare",
        model,
        {
          status: response.status,
          headers: response.headers,
          code: error.code === undefined ? undefined : String(error.code),
          message: "catalog request refused",
        },
        id.requestIdSource === "provider" ? id.requestId : undefined,
      );
    }
    const metadata = {
      ...id,
      ...usageOf(model, record(raw.usage ?? body.usage), input.resolution),
    };
    if (
      (model === NANO || model === RMBG) &&
      result !== undefined &&
      (raw.image == null || raw.image === "")
    )
      throw new EmptyImageError(
        "cloudflare image",
        metadata,
        raw.finish_reason ?? raw.finishReason ?? body.finish_reason ?? body.finishReason,
        pictureRefused(body) || pictureRefused(raw),
      );
    if (result === undefined || result === null)
      throw new ProviderError("cloudflare: empty catalog reply", metadata);
    return { result, metadata };
  };

  estimate(req: CallTypes[CallKind][0], kind: CallKind): number {
    if (kind === "audio" && "voice" in req) {
      const line = req as SpeechRequest;
      const cost = speechForecastUsd(
        { gateway: "cloudflare", model: line.model },
        line.prompt,
        line.voice,
      );
      if (cost === undefined) throw new ProviderError("cloudflare: unsupported speech request");
      return cost;
    }
    switch (kind) {
      case "vision": {
        const vision = req as VisionRequest;
        requireModel(kind, vision.model, CHAT);
        return visionForecastUsd(chat, {
          promptBytes:
            Buffer.byteLength(vision.prompt) + (vision.maxOutputTokens === undefined ? 32 : 0),
          images: vision.images.length,
          maxOutputTokens: vision.maxOutputTokens ?? 8192,
        })!;
      }
      case "decide":
        requireModel(kind, req.model, JEV);
        return jev.estimatedCostUsd;
      case "image":
      case "audio":
      case "video":
        return estimateMedia(req as ImageRequest | AudioRequest | VideoRequest, kind);
      default:
        throw new ProviderError(`cloudflare: unsupported operation ${kind}`);
    }
  }

  generateImage(req: ImageRequest) {
    return generateImage(req, this.#run, this.#fetch);
  }
  async generateSpeech({ model, prompt, voice }: SpeechRequest): Promise<AudioResult> {
    const { result, metadata } = await this.#run(model, {
      text: prompt,
      speaker: voice.id,
      encoding: "linear16",
      container: "wav",
      sample_rate: 24000,
    });
    if (!(result instanceof Uint8Array))
      throw new ProviderError("cloudflare: missing speech WAV", metadata);
    return { ...metadata, audio: { mediaType: "audio/wav", bytes: result } };
  }
  generateAudio(req: AudioRequest) {
    return generateAudio(req, this.#run, this.#fetch);
  }
  generateVideo(req: VideoRequest) {
    return generateVideo(req, this.#run, this.#fetch);
  }

  async analyzeImages(req: VisionRequest): Promise<VisionResult> {
    requireModel("vision", req.model, CHAT);
    const { result, metadata } = await this.#run(req.model, {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: req.prompt },
            ...req.images.flatMap((image) => [
              ...(image.caption ? [{ type: "text", text: image.caption }] : []),
              {
                type: "image_url",
                image_url: {
                  url: `data:${image.mediaType};base64,${Buffer.from(image.bytes).toString("base64")}`,
                },
              },
            ]),
          ],
        },
      ],
      max_tokens: req.maxOutputTokens ?? 8192,
      // The one chat model here starts at low.
      ...(req.reasoning !== undefined && {
        reasoning_effort: req.reasoning === "minimal" ? "low" : req.reasoning,
      }),
      ...(req.json && { response_format: { type: "json_object" } }),
    });
    const choice = chatReply.safeParse(result).data?.choices[0];
    if (choice?.finish_reason === "length") {
      const text = choice.message.content;
      if (!text?.trim())
        throw new ProviderError("cloudflare: reply was cut off at the output token limit", {
          ...metadata,
          providerCode: "length",
        });
      return { ...metadata, text, finishReason: "length" };
    }
    const text =
      choice?.message.content ?? (typeof result === "string" ? result : record(result).response);
    if (typeof text !== "string" || !text.trim())
      throw new ProviderError("cloudflare: empty chat reply", metadata);
    return { ...metadata, text };
  }

  async decide(req: DecisionRequest): Promise<DecisionResult> {
    requireModel("decide", req.model, JEV);
    const q = req.question;
    const criteria =
      q.type === "score"
        ? q.levels
        : q.type === "choice"
          ? q.options
          : { true: q.whenTrue, false: q.whenFalse };
    const assets = Object.fromEntries(
      req.images.map((image, index) => {
        const format =
          image.mediaType === "image/png"
            ? "png"
            : image.mediaType === "image/jpeg"
              ? "jpg"
              : undefined;
        if (!format) throw new ProviderError("cloudflare: Jev takes JPEG or PNG images");
        return [
          `image-${index + 1}`,
          { type: "image", format, data_base64: Buffer.from(image.bytes).toString("base64") },
        ];
      }),
    );
    const type = q.type === "boolean" ? "noul" : q.type;
    const { result, metadata } = await this.#run(req.model, {
      state: req.images.length ? [req.prompt, ...Object.keys(assets)] : req.prompt,
      ...(req.images.length && { assets }),
      questions: { answer: { type, instructions: q.instructions, criteria } },
    });
    const raw = decisionReply.safeParse(result).data?.answers.answer;
    if (!raw || raw.type !== type)
      throw new ProviderError(`cloudflare: missing Jev ${type} answer`, metadata);
    const answer: DecisionAnswer =
      raw.type === "noul"
        ? { type: "boolean", probability: raw.noul }
        : raw.type === "choice"
          ? { type: "choice", choice: raw.choice, probabilities: raw.probabilities }
          : { type: "score", score: raw.score, probabilities: raw.probabilities };
    return {
      ...metadata,
      answer,
      decisionSource: "decision-model",
      ...(raw.type !== "noul" && { confidence: raw.confidence }),
    };
  }
}
