import type { OpenRouter } from "@openrouter/sdk";
import { decodeAudio, encodeWav } from "../audio/engine.ts";
import { BudgetExceededError } from "../budget.ts";
import { ProviderError } from "../errors.ts";
import { sniffMediaType } from "../request.ts";
import { isQuotaRefusal, ProviderQuotaError } from "./failure.ts";
import type {
  AudioRequest,
  AudioResult,
  Billing,
  DecisionAnswer,
  DecisionRequest,
  DecisionResult,
  GenerationProvider,
  ImageInput,
  ImageRequest,
  ImageResult,
  LimitReading,
  TokenCounts,
  VisionRequest,
  VisionResult,
} from "./provider.ts";
import { requestIdOf } from "./structured.ts";

/** OpenRouter's fixed endpoint, at its SDK's own server URL; settings never move it. */
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/**
 * The audio models the adapter serves, by model id: the endpoint that makes them, the longest clip
 * in seconds and the listed price per second of output (GET /api/v1/models, 2026-12-16). Seed
 * Audio 1.0 takes a free prompt on the speech endpoint and returns MP3 or raw PCM; it takes no
 * duration, so the kind's prompt states it.
 */
export const OPENROUTER_AUDIO_MODELS: Readonly<
  Record<string, { endpoint: "speech"; maxS: number; usdPerSecond: number }>
> = {
  "bytedance-seed/seed-audio-1-0": { endpoint: "speech", maxS: 120, usdPerSecond: 0.0025 },
};

/** Every request routes only to providers that do not collect its data (#1151). */
const DENY = { dataCollection: "deny" } as const;

type Sdk = typeof import("@openrouter/sdk");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

const dataUrl = (image: ImageInput): string =>
  `data:${image.mediaType};base64,${Buffer.from(image.bytes).toString("base64")}`;

/** The route's own request fields (`providerOptions.openrouter`), its `provider` kept to deny. */
function ownOptions(providerOptions: Record<string, Record<string, unknown>> | undefined): {
  own: Record<string, unknown>;
  provider: Record<string, unknown>;
} {
  const { provider, ...own } = providerOptions?.["openrouter"] ?? {};
  return { own, provider: { ...(isRecord(provider) ? provider : {}), ...DENY } };
}

/** The token counts a call reported, reasoning included, each only when reported. */
function tokensOf(usage: unknown): { tokens?: TokenCounts } {
  if (!isRecord(usage)) return {};
  const details = isRecord(usage["completionTokensDetails"])
    ? usage["completionTokensDetails"]
    : {};
  const counts = Object.entries({
    input: toNumber(usage["promptTokens"] ?? usage["inputTokens"]),
    output: toNumber(usage["completionTokens"] ?? usage["outputTokens"]),
    reasoning: toNumber(details["reasoningTokens"]),
  }).filter((e): e is [string, number] => e[1] !== undefined);
  return counts.length > 0 ? { tokens: Object.fromEntries(counts) } : {};
}

/** The cost a response's `usage` reports, in USD. */
const costOf = (usage: unknown): { costUsd?: number } => {
  const cost = isRecord(usage) ? toNumber(usage["cost"]) : undefined;
  return cost === undefined ? {} : { costUsd: cost };
};

/**
 * The OpenRouter adapter (#1151), through OpenRouter's official SDK, `@openrouter/sdk`, given the
 * guarded `fetch`, the key explicitly and retries off, so a paid call is never repeated by the SDK.
 * Images on the images API (`input_references`), vision on chat completions, typed decisions on
 * the Decisions API, audio on the speech endpoint. Every request sets `provider.data_collection`
 * to `deny`. A call settles at the cost its response reports; one that reports none (speech) at
 * the generation's recorded cost (`GET /generation`), else its listed price. The key's own
 * spending limit is read from `GET /key`.
 */
export class OpenRouterProvider implements GenerationProvider {
  readonly billing: Billing;
  readonly audioParameters = ["durationS"] as const;
  readonly #apiKey: string | undefined;
  /** The entry's `keyAttached`: no key is held or sent; the platform's proxy attaches it. */
  readonly #keyAttached: boolean;
  readonly #keyEnv: string;
  readonly #fetch: typeof fetch;
  readonly #sdk: () => Promise<Sdk>;

  constructor(options: {
    apiKey: string | undefined;
    keyAttached?: boolean;
    keyEnv?: string;
    billing?: Omit<Billing, "hosts" | "readLimit" | "callCost">;
    fetch?: typeof fetch;
    /** Tests only: the SDK's import. */
    sdk?: () => Promise<Sdk>;
  }) {
    this.#keyAttached = options.keyAttached === true;
    this.#apiKey = this.#keyAttached ? undefined : options.apiKey || undefined;
    this.#keyEnv = options.keyEnv ?? "OPENROUTER_API_KEY";
    this.#fetch = options.fetch ?? fetch;
    this.#sdk = options.sdk ?? (() => import("@openrouter/sdk"));
    this.billing = {
      adapter: "openrouter",
      providerId: "openrouter",
      paid: true,
      settle: "reported",
      reconcile: "lookup",
      ...options.billing,
      hosts: [new URL(OPENROUTER_BASE_URL).host],
      readLimit: () => this.keyReading(),
      callCost: (requestId) => this.generationCost(requestId),
    };
  }

  /**
   * A client for one call; `seen` gets the response, whose headers carry the generation id. The SDK
   * is imported on first use, so a process that never calls OpenRouter never loads it.
   */
  async #client(label: string, seen?: { response?: Response }): Promise<OpenRouter> {
    if (this.#apiKey === undefined && !this.#keyAttached)
      throw new ProviderError(
        `openrouter ${label}: ${this.#keyEnv} is not set; the key must come from the environment, or the platform attaches it (keyAttached)`,
      );
    const { OpenRouter, HTTPClient } = await this.#sdk();
    const httpClient = new HTTPClient({ fetcher: (input, init) => this.#fetch(input, init) });
    if (seen !== undefined)
      httpClient.addHook("response", (response) => {
        seen.response = response;
      });
    return new OpenRouter({
      ...(this.#apiKey !== undefined && { apiKey: this.#apiKey }),
      serverURL: OPENROUTER_BASE_URL,
      httpClient,
      retryConfig: { strategy: "none" },
    });
  }

  async #guard<T>(label: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      throw openrouterFailure(label, error);
    }
  }

  /**
   * The key's own spending limit, its reset and its usage (`GET /key`); spends nothing. The SDK
   * checks every field of the key's record; one it refuses that this reading does not use leaves
   * the record read as sent (`lookedUp`).
   */
  async keyReading(): Promise<LimitReading> {
    const client = await this.#client("key");
    const data = await this.#guard("key", () =>
      lookedUp(() => client.apiKeys.getCurrentKeyMetadata()),
    );
    const usd = field(data, "limit", "limit");
    const used = toNumber(field(data, "usage", "usage"));
    const remaining = toNumber(field(data, "limitRemaining", "limit_remaining"));
    const period = field(data, "limitReset", "limit_reset");
    if ((usd !== null && toNumber(usd) === undefined) || used === undefined)
      throw new ProviderError("openrouter key: no limit or usage returned");
    return {
      source: "openrouter key",
      keyLimit: {
        usd: usd as number | null,
        period: typeof period === "string" ? period : "none",
        usedUsd: used,
        ...(remaining !== undefined && { remainingUsd: remaining }),
      },
    };
  }

  /**
   * OpenRouter's recorded cost of one generation (`GET /generation`, `total_cost`); spends nothing.
   * Undefined while it may still come: not known yet (404), busy or failing (429, 5xx, no answer),
   * or no key to ask with. Null when it never will: not a generation id, a request OpenRouter
   * rejects (400, 401, 403), or an answer with no cost.
   */
  async generationCost(requestId: string): Promise<number | null | undefined> {
    if (!requestId.startsWith("gen-")) return null;
    if (this.#apiKey === undefined && !this.#keyAttached) return undefined;
    const client = await this.#client("generation");
    try {
      const data = await lookedUp(() => client.generations.getGeneration({ id: requestId }));
      return toNumber(field(data, "totalCost", "total_cost")) ?? null;
    } catch (error) {
      const status = (error as { statusCode?: unknown }).statusCode;
      return status === 400 || status === 401 || status === 403 ? null : undefined;
    }
  }

  /**
   * The audio model of a request, checked before anything is sent: an unknown model, or a duration
   * past the model's longest clip, refuses. The model chooses its length: the route's estimate is
   * its longest clip at its listed price.
   */
  #audioModel(request: AudioRequest) {
    const model = OPENROUTER_AUDIO_MODELS[request.model];
    if (model === undefined)
      throw new ProviderError(
        `openrouter: unknown audio model "${request.model}"; use ${Object.keys(OPENROUTER_AUDIO_MODELS).join(" or ")}`,
      );
    const d = request.durationS;
    if (d !== undefined && !(Number.isFinite(d) && d > 0 && d <= model.maxS))
      throw new ProviderError(
        `openrouter: ${request.model} makes at most ${model.maxS} seconds, not ${String(d)}`,
      );
    return model;
  }

  /**
   * An image on the images API: the references as `input_references`, in order (a labelled layout's
   * text parts are in `prompt`); a language-served route's ratio and size tier as `aspect_ratio` and
   * `resolution`, else the route's size. The images API takes no thinking cap or mask.
   */
  async generateImage(req: ImageRequest): Promise<ImageResult> {
    const seen: { response?: Response } = {};
    const client = await this.#client("image", seen);
    const { own, provider } = ownOptions(req.providerOptions);
    const sent = req.languageImage;
    const result = await this.#guard("image", () =>
      client.images.generate({
        imageGenerationRequest: {
          ...own,
          model: req.model,
          prompt: req.prompt,
          ...(req.references.length > 0 && {
            inputReferences: req.references.map((r) => ({
              type: "image_url" as const,
              imageUrl: { url: dataUrl(r) },
            })),
          }),
          ...(sent?.aspectRatio !== undefined && { aspectRatio: sent.aspectRatio as never }),
          ...(sent?.imageSize !== undefined && { resolution: sent.imageSize as never }),
          ...(sent === undefined && req.size !== undefined && { size: req.size }),
          ...(req.seed !== undefined && { seed: req.seed }),
          responseFormat: "b64_json",
          provider,
        },
      }),
    );
    const images = result.data.flatMap((d) => {
      if (typeof d.b64Json !== "string") return [];
      const bytes = new Uint8Array(Buffer.from(d.b64Json, "base64"));
      return [{ mediaType: d.mediaType ?? sniffMediaType(bytes), bytes }];
    });
    if (images.length === 0)
      throw new ProviderError(`openrouter image: ${req.model} returned no image`);
    return {
      images,
      ...requestIdOf(seen.response?.headers.get("x-generation-id")),
      ...costOf(result.usage),
      ...tokensOf(result.usage),
    };
  }

  async analyzeImages(req: VisionRequest): Promise<VisionResult> {
    const client = await this.#client("vision");
    const { own, provider } = ownOptions(req.providerOptions);
    const result = await this.#guard("vision", () =>
      client.chat.send({
        chatRequest: {
          ...own,
          model: req.model,
          stream: false,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: req.prompt },
                ...req.images.map((i) => ({
                  type: "image_url" as const,
                  imageUrl: { url: dataUrl(i) },
                })),
              ],
            },
          ],
          ...(req.json && { responseFormat: { type: "json_object" as const } }),
          ...(req.maxOutputTokens !== undefined && { maxTokens: req.maxOutputTokens }),
          provider,
        },
      }),
    );
    const content: unknown = result.choices[0]?.message.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content
              .map((p: unknown) => (isRecord(p) && typeof p["text"] === "string" ? p["text"] : ""))
              .join("")
          : "";
    return { text, ...requestIdOf(result.id), ...costOf(result.usage), ...tokensOf(result.usage) };
  }

  /**
   * A typed decision on OpenRouter's Decisions API, asked under the id `answer`: the prompt then
   * each image as an asset, referenced in order from `state`. A Boolean is a `noul` question.
   */
  async decide(req: DecisionRequest): Promise<DecisionResult> {
    const seen: { response?: Response } = {};
    const client = await this.#client("decide", seen);
    const q = req.question;
    const question =
      q.type === "score"
        ? { type: "score" as const, instructions: q.instructions, criteria: q.levels }
        : q.type === "choice"
          ? { type: "choice" as const, instructions: q.instructions, criteria: q.options }
          : {
              type: "noul" as const,
              instructions: q.instructions,
              criteria: {
                ...(q.whenTrue !== undefined && { true: q.whenTrue }),
                ...(q.whenFalse !== undefined && { false: q.whenFalse }),
              },
            };
    const assets = Object.fromEntries(
      req.images.map((image, i) => {
        const format = image.mediaType.split("/")[1]?.toLowerCase();
        if (format !== "png" && format !== "jpeg" && format !== "jpg")
          throw new ProviderError(
            `openrouter decide: decision models take PNG or JPEG images, not ${image.mediaType}`,
          );
        return [
          `image-${i + 1}`,
          {
            type: "image" as const,
            format: format as "png" | "jpg" | "jpeg",
            dataBase64: Buffer.from(image.bytes).toString("base64"),
          },
        ];
      }),
    );
    const result = await this.#guard("decide", () =>
      client.decisions.create({
        decisionsV1Request: {
          model: req.model,
          state: [req.prompt, ...Object.keys(assets)],
          ...(req.images.length > 0 && { assets }),
          questions: { answer: question },
          provider: DENY,
        },
      }),
    );
    const raw: Record<string, unknown> = isRecord(result.answers["answer"])
      ? result.answers["answer"]
      : {};
    const probabilities = isRecord(raw["probabilities"])
      ? { probabilities: raw["probabilities"] as Record<string, number> }
      : {};
    let answer: DecisionAnswer;
    if (raw["type"] === "noul" && toNumber(raw["noul"]) !== undefined)
      answer = { type: "boolean", probability: raw["noul"] as number };
    else if (raw["type"] === "score" && toNumber(raw["score"]) !== undefined)
      answer = { type: "score", score: raw["score"] as number, ...probabilities };
    else if (raw["type"] === "choice" && typeof raw["choice"] === "string")
      answer = { type: "choice", choice: raw["choice"], ...probabilities };
    else
      throw new ProviderError(
        `openrouter decide: ${req.model} gave no ${q.type} answer (${String(raw["type"] ?? "none")})`,
      );
    const confidence = toNumber(raw["confidence"]);
    return {
      answer,
      decisionSource: "decision-model",
      ...requestIdOf(result.id, seen.response?.headers.get("x-generation-id")),
      ...costOf(result.usage),
      ...(confidence !== undefined && { confidence }),
    };
  }

  /**
   * One audio generation. On the speech endpoint the free prompt goes in `input`, raw PCM is asked
   * (its rate and channels in the content type) and kept as a 16-bit WAV, sample for sample. The
   * response reports no cost: the generation's recorded cost settles it, else its listed price for
   * the seconds returned.
   */
  async generateAudio(request: AudioRequest): Promise<AudioResult> {
    const model = this.#audioModel(request);
    const seen: { response?: Response } = {};
    const client = await this.#client("audio", seen);
    const { own, provider } = ownOptions(request.providerOptions);
    const stream = await this.#guard("audio", () =>
      client.tts.createSpeech({
        speechRequest: {
          ...own,
          model: request.model,
          input: request.prompt,
          responseFormat: "pcm",
          provider,
        },
      }),
    );
    const pcm = new Uint8Array(await new Response(stream).arrayBuffer());
    const type = seen.response?.headers.get("content-type") ?? "";
    const audio = pcmWav(pcm, type);
    const generation = seen.response?.headers.get("x-generation-id") ?? undefined;
    const recorded = generation === undefined ? undefined : await this.generationCost(generation);
    const costUsd = typeof recorded === "number" ? recorded : audio.seconds * model.usdPerSecond;
    return {
      audio: { mediaType: "audio/wav", bytes: audio.wav },
      ...requestIdOf(generation),
      costUsd,
    };
  }
}

/**
 * A free lookup's `data`: as the SDK parsed it, or, when the SDK refuses the answer of a 200 for a
 * field it requires (its records hold some forty), as OpenRouter sent it, so a lookup reads its few
 * fields whatever else the record lacks. Any other failure is thrown.
 */
async function lookedUp(call: () => Promise<{ data: unknown }>): Promise<Record<string, unknown>> {
  let value: unknown;
  try {
    value = (await call()).data;
  } catch (error) {
    const raw = (error as { name?: unknown; rawValue?: unknown }).rawValue;
    if ((error as { name?: unknown }).name !== "ResponseValidationError" || !isRecord(raw))
      throw error;
    value = raw["data"];
  }
  if (!isRecord(value)) throw new ProviderError("openrouter: the lookup returned no data");
  return value;
}

/** A field of a lookup's `data`: by the SDK's name, else by OpenRouter's. */
const field = (data: Record<string, unknown>, parsed: string, sent: string): unknown =>
  Object.hasOwn(data, parsed) ? data[parsed] : data[sent];

/**
 * Raw 16-bit little-endian PCM as a WAV, at the rate and channels its content type names
 * (`audio/pcm;rate=24000;channels=2`); any other type is refused rather than guessed.
 */
export function pcmWav(pcm: Uint8Array, contentType: string): { wav: Uint8Array; seconds: number } {
  const [type, ...params] = contentType.split(";").map((p) => p.trim().toLowerCase());
  const named = Object.fromEntries(params.map((p) => p.split("=") as [string, string]));
  const rate = Number(named["rate"]);
  const count = Number(named["channels"]);
  if (type !== "audio/pcm" || !Number.isInteger(rate) || rate < 1 || !Number.isInteger(count))
    throw new ProviderError(
      `openrouter audio: returned ${contentType || "no content type"}, not raw PCM with its rate and channels`,
    );
  const frames = Math.floor(pcm.length / (2 * count));
  if (frames === 0) throw new ProviderError("openrouter audio: returned no samples");
  const view = new DataView(pcm.buffer, pcm.byteOffset, frames * 2 * count);
  const channels = Array.from({ length: count }, () => new Float64Array(frames));
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < count; c++)
      channels[c]![i] = view.getInt16((i * count + c) * 2, true) / 32768;
  const wav = encodeWav({ name: "audio", channels, sampleRate: rate, bitDepth: "16", meta: {} });
  // The engine reads back what it wrote: a WAV the rest of core takes.
  decodeAudio(wav);
  return { wav, seconds: frames / rate };
}

/**
 * The error for a failed call: OpenRouter's status, error code and message, never the body or the
 * key. HTTP 402 (no credit, or the key's limit reached) is a spend refusal, `cap_refused`.
 */
export function openrouterFailure(label: string, error: unknown): Error {
  if (error instanceof ProviderError || error instanceof BudgetExceededError) return error;
  const e = isRecord(error) || error instanceof Error ? (error as Record<string, unknown>) : {};
  const status = toNumber(e["statusCode"]);
  const inner = isRecord(e["error"]) ? e["error"] : undefined;
  const code = inner?.["code"];
  const said = typeof inner?.["message"] === "string" ? inner["message"] : undefined;
  const body = typeof e["body"] === "string" ? e["body"].trim() : "";
  let message = said ?? (error instanceof Error ? error.message : String(error));
  if (body !== "" && message.includes(body)) message = "request failed";
  const providerCode = code === undefined || code === null ? undefined : String(code);
  const detail = [
    status !== undefined ? `HTTP ${status}` : undefined,
    providerCode !== undefined && providerCode !== String(status)
      ? `code ${providerCode}`
      : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(", ");
  const text = `openrouter ${label}: ${message}${detail ? ` (${detail})` : ""}`;
  if (isQuotaRefusal({ message, ...(status !== undefined && { status }) }))
    return new ProviderQuotaError(
      `refused: ${text}; the provider's own limit for this key is reached`,
      status,
      providerCode,
    );
  return new ProviderError(text, {
    ...(status !== undefined && { status }),
    ...(providerCode !== undefined && { providerCode }),
  });
}
