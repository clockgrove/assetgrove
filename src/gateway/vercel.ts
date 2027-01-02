import { EmptyImageError, pictureRefused, policyFinish } from "./empty-image.ts";
import { museVideo } from "../muse-video.ts";
import { inPictureCheck } from "../picture-check.ts";
import { z } from "zod";
import { decodeMp3, mp3Signature } from "../audio/mp3.ts";
import { encodeWav } from "../audio/engine.ts";
import { directedModel } from "../speech.ts";
import type * as Ai from "ai";
import { withoutAuthorization } from "./proxy.ts";
import type { createGateway } from "ai";
import { ProviderError } from "../errors.ts";
import { INTERACTIONS_IMAGE_MODELS, MASK_LABEL, sendsMask } from "../image-model.ts";
import { flattenOnMatte, hasTransparency } from "../image/masked-edit.ts";
import { createRaster, decodeImage, encodeModelPng, setPixel, sizedTo } from "../image/raster.ts";
import { maskInside } from "../regions.ts";
import type { LanguageImageSettings } from "../image-model.ts";
import { visionOptions, jsonText, userMessage } from "./structured.ts";
import { failureFacts, isQuotaRefusal, providerFailure } from "./failure.ts";
import { reportedImageSettings } from "./provider.ts";
import type {
  AudioResult,
  SpeechRequest,
  Billing,
  LimitReading,
  DecisionAnswer,
  DecisionRequest,
  DecisionResult,
  GenerationProvider,
  ImageInput,
  ImageRequest,
  ImageResult,
  ProviderJobs,
  TokenCounts,
  VideoRequest,
  VideoResult,
  VisionRequest,
  VisionResult,
} from "./provider.ts";

/** The gateway's fixed endpoint, at the gateway SDK's own path. */
const GATEWAY_BASE_URL = "https://ai-gateway.vercel.sh/v4/ai";

type Gateway = ReturnType<typeof createGateway>;
type Metadata = Record<string, Record<string, unknown> | undefined> | undefined;

function toNumber(value: unknown): number | undefined {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
}

function gatewayMeta(metadata: Metadata): Record<string, unknown> {
  return metadata?.["gateway"] ?? {};
}

function metadataRefused(metadata: Metadata): boolean {
  return Object.values(metadata ?? {}).some((entry) => entry && pictureRefused(entry));
}

function requestId(...candidates: unknown[]): {
  requestId: string;
  requestIdSource: "provider" | "local";
} {
  for (const c of candidates) {
    if (typeof c === "string" && c !== "") return { requestId: c, requestIdSource: "provider" };
  }
  return {
    requestId: `local-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    requestIdSource: "local",
  };
}

// The SDK reads deployment metadata even with an explicit key. Make's line check
// sends only this non-streaming v4 request through its single-submission guard.
export async function checkLineViaVercel(
  req: VisionRequest,
  send: typeof fetch,
  apiKey: string,
  baseURL = GATEWAY_BASE_URL,
): Promise<VisionResult> {
  const response = await send(`${baseURL.replace(/\/$/u, "")}/language-model`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
      "ai-gateway-auth-method": "api-key",
      "ai-gateway-protocol-version": "0.0.1",
      "ai-language-model-id": req.model,
      "ai-language-model-specification-version": "4",
      "ai-language-model-streaming": "false",
    },
    body: JSON.stringify({
      maxOutputTokens: req.maxOutputTokens,
      reasoning: req.reasoning,
      toolChoice: { type: "auto" },
      responseFormat: { type: "json" },
      prompt: [
        {
          role: "user",
          content: [
            { type: "text", text: req.prompt },
            ...req.images.map(({ mediaType, bytes }) => ({
              type: "file",
              mediaType,
              data: { type: "data", data: Buffer.from(bytes).toString("base64") },
            })),
          ],
        },
      ],
    }),
  });
  if (!response.ok) throw new ProviderError(`gateway speech check: HTTP ${response.status}`);
  const result = z
    .object({
      finishReason: z.object({ unified: z.string() }).nullish(),
      content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
      providerMetadata: z
        .object({
          gateway: z.object({ generationId: z.unknown(), cost: z.unknown() }).optional(),
        })
        .optional(),
      response: z.object({ id: z.unknown() }).optional(),
    })
    .parse(await response.json());
  const gw = result.providerMetadata?.gateway;
  const cost = toNumber(gw?.cost);
  return {
    finishReason: result.finishReason?.unified ?? "unknown",
    text: result.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join(""),
    ...requestId(gw?.generationId, result.response?.id, response.headers.get("x-generation-id")),
    ...(cost !== undefined && { costUsd: cost }),
  };
}

/** The back-off before each resend of a rate-limited decision call. */
const RATE_LIMIT_BACKOFF_MS = [2000, 4000, 8000, 16000];

/**
 * Decision providers rate-limit tightly: a call refused with HTTP 429 did no work, so it is
 * sent again after a back-off. Any other failure may have been billed and is never resent here:
 * the run's resume is its retry, under a reservation of its own. A quota 429 is not resent.
 */
async function retryRateLimited<T>(call: () => Promise<T>): Promise<T> {
  if (inPictureCheck()) return call();
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const facts = failureFacts(error);
      const delay = RATE_LIMIT_BACKOFF_MS[attempt];
      if (delay === undefined || facts.status !== 429 || isQuotaRefusal(facts)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/** The token counts a call reported, reasoning included, each kept only when reported. */
function reportedTokens(usage: {
  inputTokens?: number;
  outputTokens?: number;
  outputTokenDetails?: { reasoningTokens?: number };
}): { tokens?: TokenCounts } {
  const counts = Object.entries({
    input: usage.inputTokens,
    output: usage.outputTokens,
    reasoning: usage.outputTokenDetails?.reasoningTokens,
  }).filter((e): e is [string, number] => typeof e[1] === "number");
  return counts.length > 0 ? { tokens: Object.fromEntries(counts) } : {};
}

/**
 * The Vercel AI Gateway adapter, the only place that touches the `ai` SDK.
 *
 * Request ID, in order of preference: the gateway generation ID from provider metadata, the
 * `x-vercel-id` response header (images) or the response ID (vision), else a generated
 * `local-<timestamp>-<random>` with `requestIdSource: "local"`, so provenance always has one and
 * never passes it off as the provider's. Cost is the gateway's reported
 * `cost` (USD) from provider metadata, left unset when the gateway does not report one.
 */
export class VercelGateway implements GenerationProvider {
  readonly billing: Billing;
  readonly #fetch: typeof fetch | undefined;
  readonly #quiet: boolean;
  readonly #apiKey: string | undefined;
  readonly #keyAttached: boolean;
  readonly #baseURL: string;
  #gateway: Gateway | undefined;
  readonly #keyEnv: string;

  /**
   * `apiKey` and `baseURL` are always passed to the SDK, so no `*_BASE_URL` or key variable of the
   * environment ever applies. Without a key every call fails with a provider error naming
   * `keyEnv`, unless `keyAttached`: then no key is held or sent, and the platform's network
   * attaches it to each request (a Claude cloud environment's network secret).
   */
  constructor(options: {
    apiKey: string | undefined;
    quiet?: boolean;
    fetch?: typeof fetch;
    keyAttached?: boolean;
    keyEnv?: string;
    baseURL?: string;
    billing?: Omit<Billing, "hosts" | "readLimit" | "callCost">;
  }) {
    const baseURL = options.baseURL ?? GATEWAY_BASE_URL;
    this.#fetch = options.fetch;
    this.#quiet = options.quiet === true;
    this.#keyEnv = options.keyEnv ?? "VERCEL_AI_GATEWAY_API_KEY";
    this.#keyAttached = options.keyAttached === true;
    this.#apiKey = this.#keyAttached || options.apiKey === "" ? undefined : options.apiKey;
    this.#baseURL = baseURL;
    this.billing = {
      adapter: "vercel-ai-gateway",
      providerId: "vercel-ai-gateway",
      paid: true,
      settle: "reported",
      reconcile: "lookup",
      ...options.billing,
      hosts: [new URL(baseURL).host],
      readLimit: () => this.credits(),
      callCost: (requestId) => this.generationCost(requestId),
    };
  }

  /** The base URL the SDK is given when settings name none. */
  static readonly defaultBaseURL = GATEWAY_BASE_URL;

  /**
   * The `ai` SDK and the gateway client. The SDK is imported on first use, so a process that never
   * calls the gateway never loads it.
   */
  async #client(label: string): Promise<{ gateway: Gateway; ai: typeof Ai }> {
    if (this.#apiKey === undefined && !this.#keyAttached)
      throw new ProviderError(
        `gateway ${label}: ${this.#keyEnv} is not set; the gateway key must come from the environment, or the platform attaches it (keyAttached)`,
      );
    const ai = await import("ai");
    this.#gateway ??= this.#keyAttached
      ? // The SDK insists on a key; this stand-in is stripped from every request before it leaves.
        ai.createGateway({
          apiKey: "attached",
          baseURL: this.#baseURL,
          fetch: withoutAuthorization,
        })
      : ai.createGateway({ apiKey: this.#apiKey, baseURL: this.#baseURL, fetch: this.#fetch });
    return { gateway: this.#gateway, ai };
  }

  async #guard<T>(
    label: string,
    call: (gateway: Gateway, ai: typeof Ai) => Promise<T>,
  ): Promise<T> {
    const { gateway, ai } = await this.#client(label);
    try {
      return await call(gateway, ai);
    } catch (error) {
      throw providerFailure("gateway", label, error);
    }
  }

  async generateSpeech({
    model,
    prompt,
    voice,
    delivery,
    language,
  }: SpeechRequest): Promise<AudioResult> {
    // Call the SDK model directly. The higher-level helper logs provider warnings globally.
    const result = await this.#guard("speech", async (gateway) =>
      gateway.speechModel(model).doGenerate({
        text: prompt,
        voice: voice.id,
        ...(model === directedModel
          ? { instructions: delivery, language, outputFormat: "wav" }
          : { speed: voice.settings.speed, outputFormat: "mp3" }),
      }),
    );
    const meta = gatewayMeta(result.providerMetadata as Metadata);
    const cost = toNumber(meta["cost"]);
    if (delivery && result.warnings?.length)
      throw new ProviderError("speech direction was not confirmed", {
        costUsd: cost,
        ...requestId(meta["generationId"], result.response.headers?.["x-vercel-id"]),
      });
    const bytes =
      typeof result.audio === "string" ? Buffer.from(result.audio, "base64") : result.audio;
    let wav = bytes;
    if (mp3Signature(bytes)) {
      try {
        wav = encodeWav(await decodeMp3(bytes));
      } catch {
        throw new ProviderError("invalid speech MP3", {
          costUsd: cost,
          ...requestId(meta["generationId"], result.response.headers?.["x-vercel-id"]),
        });
      }
    }
    return {
      audio: { mediaType: "audio/wav", bytes: wav },
      ...requestId(meta["generationId"], result.response.headers?.["x-vercel-id"]),
      ...(cost !== undefined && { costUsd: cost }),
    };
  }

  /** The gateway's credit balance, in USD; spends nothing. */
  async credits(): Promise<LimitReading> {
    const credits = await this.#guard("credits", (g) => g.getCredits());
    const balanceUsd = toNumber((credits as { balance?: unknown }).balance);
    if (balanceUsd === undefined) throw new ProviderError("gateway credits: no balance returned");
    return { balanceUsd, source: "gateway credits" };
  }

  /**
   * The gateway's own cost of one generation (`getGenerationInfo`, `totalCost` in USD); spends
   * nothing. Undefined while the answer may still come: the gateway does not know the generation
   * yet (404), is busy or failing (429, 5xx, no response), or this process has no key to ask with.
   * Null when it never will: an ID that is not a generation ID (a response header or a local ID),
   * a request the gateway rejects (400, 401, 403), or an answer with no numeric cost.
   */
  async generationCost(requestId: string): Promise<number | null | undefined> {
    if (!requestId.startsWith("gen_")) return null;
    if (this.#apiKey === undefined && !this.#keyAttached) return undefined;
    const { gateway } = await this.#client("generation");
    let info: { totalCost?: unknown };
    try {
      info = await gateway.getGenerationInfo({ id: requestId });
    } catch (error) {
      const status = (error as { statusCode?: unknown }).statusCode;
      return status === 400 || status === 401 || status === 403 ? null : undefined;
    }
    return toNumber(info.totalCost) ?? null;
  }

  async generateImage(req: ImageRequest): Promise<ImageResult> {
    if (req.languageImage !== undefined) return this.#languageImage(req, req.languageImage);
    const result = await this.#guard("image", (gateway, ai) =>
      ai.generateImage({
        model: ai.wrapImageModel({
          model: gateway.imageModel(req.model),
          middleware: {
            // NoImageGeneratedError drops the model's terminal retry flag.
            wrapGenerate: async ({ doGenerate }) => {
              const answer = await doGenerate();
              if (answer.images.length === 0) {
                const meta = answer.providerMetadata as Metadata;
                const gw = gatewayMeta(meta);
                throw new EmptyImageError(
                  "gateway image",
                  {
                    ...requestId(gw["generationId"], answer.response.headers?.["x-vercel-id"]),
                    costUsd: toNumber(gw["cost"]),
                  },
                  gw["finishReason"],
                  answer.isRetryable === false || metadataRefused(meta),
                );
              }
              return this.#quiet ? { ...answer, warnings: [] } : answer;
            },
          },
        }),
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
    const meta = result.providerMetadata as Metadata;
    const gw = gatewayMeta(meta);
    const seed =
      toNumber(gw["seed"]) ??
      Object.values(meta ?? {})
        .map((entry) => toNumber(entry?.["seed"]))
        .find((s) => s !== undefined);
    const cost = toNumber(gw["cost"]);
    const reported = reportedImageSettings(meta);
    return {
      images: result.images.map((i) => ({ mediaType: i.mediaType, bytes: i.uint8Array })),
      ...requestId(gw["generationId"], result.responses[0]?.headers?.["x-vercel-id"]),
      ...(cost !== undefined && { costUsd: cost }),
      ...(seed !== undefined && { seed }),
      ...(reported !== undefined && { reported }),
    };
  }

  /**
   * An image from a model the gateway serves as a language model (Google's Gemini image
   * models): the prompt and references as one user message (in the order of `parts` on the
   * labelled layout, each image beside its label), the answer's image files kept. The
   * output's aspect ratio and size tier go in the form the model's Google API takes: a
   * `responseFormat` image entry, asking for PNG, for a model on the Interactions API
   * (`INTERACTIONS_IMAGE_MODELS`), else `imageConfig`; each over what the route's own options give.
   * Thinking is capped by `maxOutputTokens`, which does not count the image itself. A mask goes
   * only to a model that takes one (`MASKED_IMAGE_MODELS`), last, after its label, with the image
   * it edits sent opaque (`maskedInputs`); any other model is sent no mask.
   */
  async #languageImage(req: ImageRequest, sent: LanguageImageSettings): Promise<ImageResult> {
    const own = req.providerOptions ?? {};
    const google = own["google"] ?? {};
    const shape = {
      ...(sent.aspectRatio !== undefined && { aspectRatio: sent.aspectRatio }),
      ...(sent.imageSize !== undefined && { imageSize: sent.imageSize }),
    };
    let image: Record<string, unknown>;
    if (INTERACTIONS_IMAGE_MODELS.has(req.model)) {
      const ownFormat = Array.isArray(google["responseFormat"]) ? google["responseFormat"] : [];
      const ownImage = ownFormat.find(
        (f): f is Record<string, unknown> =>
          f !== null && typeof f === "object" && (f as { type?: unknown }).type === "image",
      );
      image = { responseFormat: [{ ...ownImage, type: "image", mimeType: "image/png", ...shape }] };
    } else {
      const ownConfig = google["imageConfig"];
      image = {
        responseModalities: ["IMAGE"],
        imageConfig: { ...(typeof ownConfig === "object" && ownConfig), ...shape },
      };
    }
    const providerOptions = { ...own, google: { ...google, ...image } };
    const masked =
      req.mask !== undefined && sendsMask(req.model, req.references.length, true)
        ? maskedInputs(req.references[0]!, req.mask)
        : undefined;
    const result = await this.#guard("image", (gateway, ai) =>
      ai.generateText({
        ...(this.#quiet && { onWarning: () => {} }),
        model: gateway.languageModel(req.model),
        // One request per reservation: an SDK retry would resend a paid call.
        maxRetries: 0,
        maxOutputTokens: sent.maxOutputTokens,
        messages: [
          {
            role: "user",
            content: [
              ...(
                req.parts ?? [
                  { text: req.prompt },
                  ...req.references.map((_r, reference) => ({ reference })),
                ]
              ).map((part) => {
                if ("text" in part) return { type: "text" as const, text: part.text };
                const r =
                  masked?.base !== undefined && part.reference === 0
                    ? masked.base
                    : req.references[part.reference]!;
                return { type: "file" as const, data: r.bytes, mediaType: r.mediaType };
              }),
              ...(masked === undefined
                ? []
                : [
                    { type: "text" as const, text: MASK_LABEL },
                    { type: "file" as const, data: masked.mask, mediaType: "image/png" },
                  ]),
            ],
          },
        ],
        providerOptions: providerOptions as unknown as Record<string, never>,
      }),
    );
    const images = result.files.filter((f) => f.mediaType.startsWith("image/"));
    const gw = gatewayMeta(result.providerMetadata as Metadata);
    const cost = toNumber(gw["cost"]);
    const ids = requestId(gw["generationId"], result.response.id);
    if (images.length === 0)
      throw new EmptyImageError(
        `gateway image: ${req.model}`,
        { ...ids, costUsd: cost },
        result.finishReason,
        metadataRefused(result.providerMetadata as Metadata) ||
          policyFinish(result.rawFinishReason ?? ""),
      );
    // The settings the provider reports it used, its thinking level among them.
    const reported = reportedImageSettings(result.providerMetadata);
    return {
      images: images.map((f) => ({ mediaType: f.mediaType, bytes: f.uint8Array })),
      ...ids,
      ...(cost !== undefined && { costUsd: cost }),
      ...reportedTokens(result.usage),
      ...(reported !== undefined && { reported }),
    };
  }

  /**
   * The gateway's video call, as the SDK takes it. Disable optional audio. Muse always
   * includes audio, which core removes before storing the clip.
   */
  #videoArgs(req: VideoRequest) {
    return {
      // One request per reservation: an SDK retry would resend a paid call.
      maxRetries: 0,
      prompt: req.prompt,
      frameImages: [
        { image: req.firstFrame.bytes, frameType: "first_frame" as const },
        ...(req.lastFrame !== undefined
          ? [{ image: req.lastFrame.bytes, frameType: "last_frame" as const }]
          : []),
      ],
      ...(req.model !== museVideo.model && { generateAudio: false }),
      ...(req.aspectRatio && { aspectRatio: req.aspectRatio }),
      ...(req.durationS !== undefined && { duration: req.durationS }),
      ...(req.seed !== undefined && { seed: req.seed }),
      ...(req.providerOptions !== undefined && {
        providerOptions: req.providerOptions as Record<string, never>,
      }),
    };
  }

  /** One clip, submitted and awaited in this process. Core serves video through `jobs.video`. */
  async generateVideo(req: VideoRequest): Promise<VideoResult> {
    const result = await this.#guard("video", (gateway, ai) =>
      ai.experimental_generateVideo({
        model: gateway.videoModel(req.model),
        ...this.#videoArgs(req),
      }),
    );
    const gw = gatewayMeta(result.providerMetadata as Metadata);
    const cost = toNumber(gw["cost"]);
    return {
      video: { mediaType: result.video.mediaType, bytes: result.video.uint8Array },
      ...requestId(gw["generationId"], result.responses[0]?.headers?.["x-vercel-id"]),
      ...(cost !== undefined && { costUsd: cost }),
    };
  }

  /**
   * Video as a queued job (design section 9): the SDK's start returns an operation reference that
   * any process can ask about, so core journals it before the wait and a resumed run collects the
   * same clip instead of paying for another. The handle is the model and that reference, as JSON.
   * The gateway takes no idempotency key and cannot find a job by one.
   */
  readonly jobs: ProviderJobs = {
    video: {
      submit: async (request) => {
        const started = await this.#guard("video", (gateway, ai) =>
          ai.experimental_startVideo({
            model: gateway.videoModel(request.model),
            ...this.#videoArgs(request),
          }),
        );
        return JSON.stringify({ model: request.model, operation: started.operation });
      },
      status: async (handle) => {
        const status = await this.#videoStatus(handle);
        return status.status === "completed"
          ? "done"
          : status.status === "error"
            ? "failed"
            : "running";
      },
      result: async (handle) => {
        const status = await this.#videoStatus(handle);
        if (status.status !== "completed")
          throw new ProviderError(
            `gateway video: the job is ${status.status}${status.status === "error" ? `: ${status.error}` : ""}`,
          );
        const clip = status.videos[0];
        if (clip === undefined) throw new ProviderError("gateway video: the job returned no clip");
        let bytes: Uint8Array;
        if (clip.type === "base64") bytes = new Uint8Array(Buffer.from(clip.data, "base64"));
        else if (clip.type === "binary") bytes = clip.data;
        else if (clip.type === "url") {
          // The clip is served from the model's own CDN, not the gateway: name the host, which a
          // sandbox or firewall has to allow.
          const host = new URL(clip.url).host;
          const response = await fetch(clip.url).catch((cause: unknown) => {
            throw new ProviderError(`gateway video: the clip download from ${host} failed`, {
              cause,
            });
          });
          if (!response.ok)
            throw new ProviderError(
              `gateway video: the clip download from ${host} answered ${response.status}`,
            );
          bytes = new Uint8Array(await response.arrayBuffer());
        } else throw new ProviderError("gateway video: the clip was delivered elsewhere, not here");
        const gw = gatewayMeta(status.providerMetadata as Metadata);
        const cost = toNumber(gw["cost"]);
        return {
          video: { mediaType: clip.mediaType, bytes },
          ...requestId(gw["generationId"], status.response.headers?.["x-vercel-id"]),
          ...(cost !== undefined && { costUsd: cost }),
        };
      },
    },
  };

  /** One status read of a video job; spends nothing. */
  async #videoStatus(handle: string) {
    const { model, operation } = JSON.parse(handle) as { model: string; operation: Ai.JSONValue };
    return this.#guard("video", (gateway, ai) =>
      ai.experimental_getVideoStatus(gateway.videoModel(model), { operation, maxRetries: 0 }),
    );
  }

  async analyzeImages(req: VisionRequest): Promise<VisionResult> {
    const options = visionOptions(req, "openai");
    const result = await this.#guard("vision", (gateway, ai) =>
      ai.generateText({
        ...(this.#quiet && { onWarning: () => {} }),
        model: gateway.languageModel(req.model),
        maxRetries: 0,
        ...(req.json && { output: jsonText(ai.Output, req.responseSchema) }),
        messages: userMessage(req.prompt, req.images),
        ...(options !== undefined && {
          providerOptions: options as Record<string, never>,
        }),
        ...(req.maxOutputTokens !== undefined && { maxOutputTokens: req.maxOutputTokens }),
        ...(req.reasoning !== undefined && { reasoning: req.reasoning }),
      }),
    );
    const gw = gatewayMeta(result.providerMetadata as Metadata);
    const cost = toNumber(gw["cost"]);
    return {
      text: result.text,
      ...(result.finishReason !== "stop" && { finishReason: result.finishReason }),
      ...requestId(gw["generationId"], result.response.id),
      ...(cost !== undefined && { costUsd: cost }),
      ...reportedTokens(result.usage),
    };
  }

  /**
   * A typed decision through the gateway's decision models. The question is always asked under
   * the ID `answer`. Confidence is the provider's own statistic from provider metadata
   * (Perplexity and TypeSafe report one per question), when it reports one.
   */
  async decide(req: DecisionRequest): Promise<DecisionResult> {
    const q = req.question;
    const question =
      q.type === "score"
        ? { type: "score" as const, instructions: q.instructions, criteria: q.levels }
        : q.type === "choice"
          ? { type: "choice" as const, instructions: q.instructions, criteria: q.options }
          : {
              type: "boolean" as const,
              instructions: q.instructions,
              criteria: {
                ...(q.whenTrue !== undefined && { true: q.whenTrue }),
                ...(q.whenFalse !== undefined && { false: q.whenFalse }),
              },
            };
    const result = await this.#guard("decide", (gateway, ai) =>
      retryRateLimited(() =>
        ai.experimental_decide({
          model: gateway.decisionModel(req.model),
          state: [
            { type: "text", text: req.prompt },
            ...req.images.map((i) => ({
              type: "file" as const,
              mediaType: i.mediaType,
              data: i.bytes,
            })),
          ],
          questions: { answer: question },
          maxRetries: 0,
        }),
      ),
    );
    const raw = result.answers.answer as
      | { type: "score"; score: number; probabilities?: Record<string, number> }
      | { type: "boolean"; probability: number }
      | { type: "choice"; choice: string; probabilities?: Record<string, number> };
    const answer: DecisionAnswer =
      raw.type === "score"
        ? {
            type: "score",
            score: raw.score,
            ...(raw.probabilities !== undefined && { probabilities: raw.probabilities }),
          }
        : raw.type === "choice"
          ? {
              type: "choice",
              choice: raw.choice,
              ...(raw.probabilities !== undefined && { probabilities: raw.probabilities }),
            }
          : { type: "boolean", probability: raw.probability };
    const meta = result.providerMetadata as Metadata;
    const confidence = Object.values(meta ?? {})
      .map((entry) => {
        const c = entry?.["confidence"];
        return toNumber(
          c !== null && typeof c === "object" ? (c as Record<string, unknown>)["answer"] : c,
        );
      })
      .find((c) => c !== undefined);
    const cost = toNumber(gatewayMeta(meta)["cost"]);
    return {
      answer,
      decisionSource: "decision-model",
      ...requestId(gatewayMeta(meta)["generationId"], result.response.id),
      ...(cost !== undefined && { costUsd: cost }),
      ...(confidence !== undefined && { confidence }),
    };
  }
}

/**
 * What a model that takes a mask is sent: the image it edits flattened opaque on the matte
 * (only when it has transparency; an opaque image goes as given), and the mask, in Assetgrove's
 * region convention, as an opaque binary PNG of the image's size: white inside, black outside.
 */
function maskedInputs(
  edited: ImageInput,
  mask: ImageInput,
): { base?: ImageInput; mask: Uint8Array } {
  const image = decodeImage(edited.bytes);
  const region = decodeImage(mask.bytes);
  const sized = sizedTo(region, image);
  const binary = createRaster(image.width, image.height);
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++)
      setPixel(binary, x, y, maskInside(sized, x, y) ? [255, 255, 255, 255] : [0, 0, 0, 255]);
  return {
    ...(hasTransparency(image) && {
      base: { mediaType: "image/png", bytes: encodeModelPng(flattenOnMatte(image)) },
    }),
    mask: encodeModelPng(binary),
  };
}
