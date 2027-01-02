import { EmptyImageError, pictureRefused } from "./empty-image.ts";
import { fitsDuration, LYRIA_4, SEED_AUDIO } from "../audio/duration.ts";
import type { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { EventSourceParserStream } from "eventsource-parser/stream";
import { decodeAudio, encodeWav } from "../audio/engine.ts";
import { mp3Signature } from "../audio/mp3.ts";
import { InputError, ProviderError } from "../errors.ts";
import { sniffMediaType } from "../request.ts";
import { providerFailure } from "./failure.ts";
import type {
  AudioRequest,
  AudioResult,
  SpeechRequest,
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
import { jsonText, requestIdOf, userMessage } from "./structured.ts";

/** OpenRouter's fixed endpoint, at its SDK's own server URL; settings never move it. */
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/**
 * The audio models the adapter serves, by model id: the endpoint that makes them, the shortest and
 * longest clip in seconds and the listed price (GET /api/v1/models). Seed Audio 1.0
 * takes a free prompt on the speech endpoint and returns MP3 or raw PCM, at a price per second of
 * output. Lyria 4 answers a streamed chat completion with an MP3, at a price per song.
 * Neither takes a duration, so the kind's prompt states it.
 */
export const OPENROUTER_AUDIO_MODELS: Readonly<
  Record<
    string,
    | { endpoint: "speech"; minS: number; maxS: number; usdPerSecond: number }
    | { endpoint: "chat-stream"; minS: number; maxS: number; usdPerSong: number }
  >
> = {
  "bytedance-seed/seed-audio-1-0": {
    endpoint: "speech",
    minS: SEED_AUDIO.minDurationS,
    maxS: SEED_AUDIO.maxDurationS,
    usdPerSecond: 0.0025,
  },
  "google/lyria-4": {
    endpoint: "chat-stream",
    minS: LYRIA_4.minDurationS,
    maxS: LYRIA_4.maxDurationS,
    usdPerSong: 0.1,
  },
};

/**
 * How long a streamed music call may run before it fails: ten minutes. Lyria took about 15 s live
 * for 45 s of audio; at that pace its longest, 307 s, takes under two minutes, so this is some six
 * times that, and a generation kept open only by `: OPENROUTER PROCESSING` lines still ends.
 */
export const STREAM_DEADLINE_MS = 600_000;

/** Every request routes only to providers that do not collect its data. */
const DENY = { data_collection: "deny" } as const;

/** What an audio result records of where OpenRouter sent it: the upstream it names, data denied. */
const upstreamOf = (provider: unknown) => ({
  upstream: {
    ...(typeof provider === "string" && provider !== "" && { provider }),
    dataCollection: DENY.data_collection,
  },
});

type Client = ReturnType<typeof createOpenAICompatible>;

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

/** The token counts a response's `usage` reported, reasoning included, each only when reported. */
function tokensOf(usage: unknown): { tokens?: TokenCounts } {
  if (!isRecord(usage)) return {};
  const details = isRecord(usage["completion_tokens_details"])
    ? usage["completion_tokens_details"]
    : {};
  const counts = Object.entries({
    input: toNumber(usage["prompt_tokens"] ?? usage["input_tokens"]),
    output: toNumber(usage["completion_tokens"] ?? usage["output_tokens"]),
    reasoning: toNumber(details["reasoning_tokens"]),
  }).filter((e): e is [string, number] => e[1] !== undefined);
  return counts.length > 0 ? { tokens: Object.fromEntries(counts) } : {};
}

/**
 * What a call cost, in USD: OpenRouter's charge, plus, when it ran on the account's own provider
 * key (BYOK, `isByok`), what that provider charged (`upstream`), for which OpenRouter's charge is
 * only its fee. A BYOK call whose upstream charge is missing has no known cost.
 */
function billed(cost: unknown, isByok: unknown, upstream: unknown): number | undefined {
  // A negative charge is no refund the ledger may count: each part is at least $0.
  const atLeastZero = (n: number | undefined) => (n === undefined ? undefined : Math.max(0, n));
  const fee = atLeastZero(toNumber(cost));
  if (fee === undefined) return undefined;
  if (isByok !== true) return fee;
  const theirs = atLeastZero(toNumber(upstream));
  return theirs === undefined ? undefined : fee + theirs;
}

/** The cost a response's `usage` reports, in USD (`billed`). */
const costOf = (usage: unknown): { costUsd?: number } => {
  if (!isRecord(usage)) return {};
  const details = isRecord(usage["cost_details"]) ? usage["cost_details"] : {};
  const cost = billed(usage["cost"], usage["is_byok"], details["upstream_inference_cost"]);
  return cost === undefined ? {} : { costUsd: cost };
};

/** Request fields a route's own options may not set on a chat request: the call's own. */
const CHAT_FIELDS = ["model", "messages", "response_format", "stream", "max_tokens", "provider"];

/** A failed request: OpenRouter's status, its error code and message, never the body. */
class OpenRouterHttpError extends Error {
  readonly statusCode: number;
  readonly headers: Headers;
  readonly data: { error: Record<string, unknown> };
  constructor(statusCode: number, error: Record<string, unknown>, headers: Headers) {
    super(typeof error["message"] === "string" ? error["message"] : `HTTP ${statusCode}`);
    this.statusCode = statusCode;
    this.headers = headers;
    const code = error["code"];
    // failureFacts reads a string code; OpenRouter's is often the status itself.
    this.data = { error: { ...(typeof code === "string" && { code }) } };
  }
}

/**
 * The OpenRouter adapter. Vision goes through chat completions on the AI SDK's
 * OpenAI-compatible provider. Images (`POST /images`, references as `input_references`), typed
 * decisions (`POST /decisions`), audio (`POST /audio/speech`) and the free key and generation
 * lookups are plain JSON requests, because no SDK without an install script covers them
 * (docs/decisions/billing.md#openrouter-requests-are-written-here-vision-runs-on-the-ai-sdk). Every request goes through the guarded `fetch`, once (no retries), and sets
 * `provider.data_collection` to `deny`. A call settles at the cost its response reports; one that
 * reports none (speech) at the generation's recorded cost (`GET /generation`), else its listed
 * price. The key's own spending limit is read from `GET /key`.
 */
export class OpenRouterProvider implements GenerationProvider {
  readonly billing: Billing;
  readonly audioParameters = ["durationS"] as const;
  readonly #quiet: boolean;
  readonly #apiKey: string | undefined;
  /** The entry's `keyAttached`: no key is held or sent; the platform's proxy attaches it. */
  readonly #keyAttached: boolean;
  readonly #keyEnv: string;
  readonly #fetch: typeof fetch;
  readonly #streamDeadlineMs: number;
  #chat: Client | undefined;

  constructor(options: {
    apiKey: string | undefined;
    quiet?: boolean;
    keyAttached?: boolean;
    keyEnv?: string;
    billing?: Omit<Billing, "hosts" | "readLimit" | "callCost">;
    fetch?: typeof fetch;
    /** How long a streamed call may run; `STREAM_DEADLINE_MS` unless given. */
    streamDeadlineMs?: number;
  }) {
    this.#streamDeadlineMs = options.streamDeadlineMs ?? STREAM_DEADLINE_MS;
    this.#keyAttached = options.keyAttached === true;
    this.#apiKey = this.#keyAttached ? undefined : options.apiKey || undefined;
    this.#quiet = options.quiet === true;
    this.#keyEnv = options.keyEnv ?? "OPENROUTER_API_KEY";
    this.#fetch = options.fetch ?? fetch;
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

  #needKey(label: string): void {
    if (this.#apiKey === undefined && !this.#keyAttached)
      throw new ProviderError(
        `openrouter ${label}: ${this.#keyEnv} is not set; the key must come from the environment, or the platform attaches it (keyAttached)`,
      );
  }

  /** The guarded `fetch` with the key as a Bearer header, or none when the platform attaches it. */
  #send = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    headers.delete("authorization");
    if (this.#apiKey !== undefined) headers.set("authorization", `Bearer ${this.#apiKey}`);
    return this.#fetch(input, { ...init, headers });
  };

  /** One request to `path`; a non-2xx answer throws OpenRouter's status, code and message. */
  async #request(
    label: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<Response> {
    this.#needKey(label);
    const response = await this.#send(`${OPENROUTER_BASE_URL}${path}`, {
      method: body === undefined ? "GET" : "POST",
      ...(signal !== undefined && { signal }),
      ...(body !== undefined && {
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    if (!response.ok) {
      const parsed: unknown = await response.json().catch(() => undefined);
      const error = isRecord(parsed) && isRecord(parsed["error"]) ? parsed["error"] : {};
      throw new OpenRouterHttpError(response.status, error, response.headers);
    }
    return response;
  }

  async #json(label: string, path: string, body?: unknown) {
    const response = await this.#request(label, path, body);
    const parsed: unknown = await response.json();
    if (!isRecord(parsed)) throw new ProviderError(`openrouter ${label}: the answer is not JSON`);
    return { json: parsed, response };
  }

  async #guard<T>(label: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      throw providerFailure("openrouter", label, error);
    }
  }

  /**
   * The budget that bounds the key, its reset and its spend (`GET /key`); spends nothing. That is
   * the key's own limit, unless `effective_budget` names another that blocks it first.
   */
  async keyReading(): Promise<LimitReading> {
    const { json } = await this.#guard("key", () => this.#json("key", "/key"));
    const data = isRecord(json["data"]) ? json["data"] : {};
    const byokSpent = (toNumber(data["byok_usage"]) ?? 0) > 0;
    // The budget that blocks the key first (a guardrail's or a workspace's), when it is not the
    // key's own limit: that is the bound a declared key-budget must match.
    const first = isRecord(data["effective_budget"]) ? data["effective_budget"] : undefined;
    if (first !== undefined && first["scope"] !== "key_limit") {
      const usd = toNumber(first["limit_usd"]);
      const used = toNumber(first["spend_usd"]);
      if (usd === undefined || used === undefined)
        throw new ProviderError("openrouter key: its effective budget has no limit or spend");
      const remaining = toNumber(first["remaining_usd"]);
      const period = first["reset_interval"];
      return {
        source: "openrouter key",
        keyLimit: {
          usd,
          period: typeof period === "string" ? period : "none",
          usedUsd: used,
          ...(remaining !== undefined && { remainingUsd: remaining }),
          scope: String(first["scope"]),
          ...(byokSpent && first["include_byok"] !== true && { byokUncounted: true }),
        },
      };
    }
    const usd = data["limit"];
    const used = toNumber(data["usage"]);
    const remaining = toNumber(data["limit_remaining"]);
    const period = data["limit_reset"];
    if ((usd !== null && toNumber(usd) === undefined) || used === undefined)
      throw new ProviderError("openrouter key: no limit or usage returned");
    return {
      source: "openrouter key",
      keyLimit: {
        usd: usd as number | null,
        period: typeof period === "string" ? period : "none",
        usedUsd: used,
        ...(remaining !== undefined && { remainingUsd: remaining }),
        ...(byokSpent && data["include_byok_in_limit"] !== true && { byokUncounted: true }),
      },
    };
  }

  /**
   * OpenRouter's recorded cost of one generation (`GET /generation`, `total_cost`); spends nothing.
   * Undefined while it may still come: not known yet (404), busy or failing (429, 5xx, no answer),
   * or no key to ask with, or a BYOK generation with no upstream charge recorded. Null when it never
   * will: not a generation id, a request OpenRouter rejects (400, 401, 403), or an answer with no
   * cost. A BYOK generation costs its `total_cost` (OpenRouter's fee) plus `upstream_inference_cost`.
   */
  async generationCost(requestId: string): Promise<number | null | undefined> {
    if (!requestId.startsWith("gen-")) return null;
    if (this.#apiKey === undefined && !this.#keyAttached) return undefined;
    try {
      const { json } = await this.#json(
        "generation",
        `/generation?id=${encodeURIComponent(requestId)}`,
      );
      const data = isRecord(json["data"]) ? json["data"] : {};
      if (toNumber(data["total_cost"]) === undefined) return null;
      // A BYOK generation whose upstream charge is not recorded yet may still get it.
      return billed(data["total_cost"], data["is_byok"], data["upstream_inference_cost"]);
    } catch (error) {
      const status = error instanceof OpenRouterHttpError ? error.statusCode : undefined;
      return status === 400 || status === 401 || status === 403 ? null : undefined;
    }
  }

  /**
   * The audio model of a request, checked before anything is sent: an unknown model, or a duration
   * outside the model's clip lengths, refuses. The model chooses its length: a per-second route's
   * estimate is its longest clip at its listed price.
   */
  #audioModel(request: AudioRequest) {
    const model = OPENROUTER_AUDIO_MODELS[request.model];
    if (model === undefined)
      throw new ProviderError(
        `openrouter: unknown audio model "${request.model}"; use ${Object.keys(OPENROUTER_AUDIO_MODELS).join(" or ")}`,
      );
    const d = request.durationS;
    if (d !== undefined && !fitsDuration(d, { minDurationS: model.minS, maxDurationS: model.maxS }))
      throw new ProviderError(
        model.minS > 0
          ? `openrouter: ${request.model} makes ${model.minS} to ${model.maxS} seconds, not ${String(d)}`
          : `openrouter: ${request.model} makes at most ${model.maxS} seconds, not ${String(d)}`,
      );
    return model;
  }

  /**
   * An image on the images API: the references as `input_references`, in order (a labelled layout's
   * text parts are in `prompt`); a language-served route's ratio and size tier as `aspect_ratio` and
   * `resolution`, else the route's size. The images API takes no thinking cap or mask.
   */
  async generateImage(req: ImageRequest): Promise<ImageResult> {
    const { own, provider } = ownOptions(req.providerOptions);
    const sent = req.languageImage;
    const { json, response } = await this.#guard("image", () =>
      this.#json("image", "/images", {
        ...own,
        model: req.model,
        prompt: req.prompt,
        ...(req.references.length > 0 && {
          input_references: req.references.map((r) => ({
            type: "image_url",
            image_url: { url: dataUrl(r) },
          })),
        }),
        ...(sent?.aspectRatio !== undefined && { aspect_ratio: sent.aspectRatio }),
        ...(sent?.imageSize !== undefined && { resolution: sent.imageSize }),
        ...(sent === undefined && req.size !== undefined && { size: req.size }),
        ...(req.seed !== undefined && { seed: req.seed }),
        response_format: "b64_json",
        provider,
      }),
    );
    const data = Array.isArray(json["data"]) ? json["data"] : [];
    const images = data.flatMap((d: unknown) => {
      if (!isRecord(d) || typeof d["b64_json"] !== "string" || !d["b64_json"].trim()) return [];
      const bytes = new Uint8Array(Buffer.from(d["b64_json"], "base64"));
      const mediaType = typeof d["media_type"] === "string" ? d["media_type"] : undefined;
      return [{ mediaType: mediaType ?? sniffMediaType(bytes), bytes }];
    });
    const ids = requestIdOf(response.headers.get("x-generation-id"), json["id"]);
    const costs = costOf(json["usage"]);
    if (images.length === 0) {
      const item = isRecord(data[0]) ? data[0] : {};
      throw new EmptyImageError(
        `openrouter image: ${req.model}`,
        { ...ids, ...costs },
        json["finish_reason"] ?? item["finish_reason"] ?? json["finishReason"],
        pictureRefused(json) || pictureRefused(item),
      );
    }
    return {
      images,
      ...ids,
      ...costs,
      ...tokensOf(json["usage"]),
    };
  }

  /** Vision on chat completions, through the AI SDK's OpenAI-compatible provider. */
  async analyzeImages(req: VisionRequest): Promise<VisionResult> {
    this.#needKey("vision");
    const [{ createOpenAICompatible }, ai] = await Promise.all([
      import("@ai-sdk/openai-compatible"),
      import("ai"),
    ]);
    this.#chat ??= createOpenAICompatible({
      name: "openrouter",
      baseURL: OPENROUTER_BASE_URL,
      fetch: this.#send,
    });
    const chat = this.#chat;
    const { own: options, provider } = ownOptions(req.providerOptions);
    const own = Object.fromEntries(
      Object.entries(options).filter(([key]) => !CHAT_FIELDS.includes(key)),
    );
    const result = await this.#guard("vision", () =>
      ai.generateText({
        ...(this.#quiet && { onWarning: () => {} }),
        model: chat.chatModel(req.model),
        // One request per reservation: an SDK retry would resend a paid call.
        maxRetries: 0,
        // The body carries OpenRouter's `usage.cost`, which the SDK's usage leaves out.
        include: { responseBody: true },
        messages: userMessage(req.prompt, req.images),
        ...(req.json && { output: jsonText(ai.Output, req.responseSchema) }),
        ...(req.maxOutputTokens !== undefined && { maxOutputTokens: req.maxOutputTokens }),
        ...(req.reasoning !== undefined && { reasoning: req.reasoning }),
        providerOptions: { openrouter: { ...own, provider } } as never,
      }),
    );
    const body: Record<string, unknown> = isRecord(result.response.body)
      ? result.response.body
      : {};
    return {
      text: result.text,
      ...(result.finishReason === "length" && { finishReason: result.finishReason }),
      ...requestIdOf(result.response.id, body["id"]),
      ...costOf(body["usage"]),
      ...tokensOf(body["usage"]),
    };
  }

  /**
   * A typed decision on OpenRouter's Decisions API, asked under the id `answer`: the prompt then
   * each image as an asset, referenced in order from `state`. A Boolean is a `noul` question.
   */
  async decide(req: DecisionRequest): Promise<DecisionResult> {
    const q = req.question;
    const question =
      q.type === "score"
        ? { type: "score", instructions: q.instructions, criteria: q.levels }
        : q.type === "choice"
          ? { type: "choice", instructions: q.instructions, criteria: q.options }
          : {
              type: "noul",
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
        const asset = {
          type: "image",
          format,
          data_base64: Buffer.from(image.bytes).toString("base64"),
        };
        return [`image-${i + 1}`, asset];
      }),
    );
    const { json, response } = await this.#guard("decide", () =>
      this.#json("decide", "/decisions", {
        model: req.model,
        state: [req.prompt, ...Object.keys(assets)],
        ...(req.images.length > 0 && { assets }),
        questions: { answer: question },
        provider: DENY,
      }),
    );
    const answers = isRecord(json["answers"]) ? json["answers"] : {};
    const raw = isRecord(answers["answer"]) ? answers["answer"] : {};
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
      ...requestIdOf(json["id"], response.headers.get("x-generation-id")),
      ...costOf(json["usage"]),
      ...(confidence !== undefined && { confidence }),
    };
  }

  async generateSpeech({ model, prompt, voice }: SpeechRequest): Promise<AudioResult> {
    const { pcm, contentType, generation } = await this.#guard("audio", async () => {
      const response = await this.#request("audio", "/audio/speech", {
        model,
        input: prompt,
        voice: voice.id,
        response_format: "pcm",
        provider: { ...DENY, allow_fallbacks: false },
      });
      return {
        pcm: new Uint8Array(await response.arrayBuffer()),
        contentType: response.headers.get("content-type") ?? "",
        generation: response.headers.get("x-generation-id"),
      };
    });
    const { wav: bytes } = pcmWav(pcm, contentType);
    const recorded = generation ? await this.generationCost(generation) : undefined;
    return {
      audio: { mediaType: "audio/wav", bytes },
      ...requestIdOf(generation),
      ...(typeof recorded === "number" && { costUsd: recorded }),
      ...upstreamOf(undefined),
    };
  }

  /**
   * One audio generation. On the speech endpoint the free prompt goes in `input`, raw PCM is asked
   * (its rate and channels in the content type) and kept as a 16-bit WAV, sample for sample. The
   * response reports no cost: the generation's recorded cost settles it; before it is recorded, the
   * listed price for the seconds returned is the call's estimate, for reconcile to settle.
   */
  async generateAudio(request: AudioRequest): Promise<AudioResult> {
    const model = this.#audioModel(request);
    if (model.endpoint === "chat-stream") return this.#streamedAudio(request);
    if (request.inputAudio !== undefined && request.inputAudio.length > 0)
      throw new InputError(`${request.model} on the speech endpoint takes no input audio`);
    const { own, provider } = ownOptions(request.providerOptions);
    const { pcm, response } = await this.#guard("audio", async () => {
      const response = await this.#request("audio", "/audio/speech", {
        ...own,
        model: request.model,
        input: request.prompt,
        response_format: "pcm",
        provider,
      });
      return { pcm: new Uint8Array(await response.arrayBuffer()), response };
    });
    const audio = pcmWav(pcm, response.headers.get("content-type") ?? "");
    const generation = response.headers.get("x-generation-id") ?? undefined;
    const recorded = generation === undefined ? undefined : await this.generationCost(generation);
    return {
      audio: { mediaType: "audio/wav", bytes: audio.wav },
      ...requestIdOf(generation),
      // Not recorded yet (it often takes a few seconds): the listed price, settled as an estimate
      // that reconcile settles to the generation's cost.
      ...(typeof recorded === "number"
        ? { costUsd: recorded }
        : { estimateUsd: audio.seconds * model.usdPerSecond }),
      ...upstreamOf(undefined),
    };
  }

  /**
   * Music on a streamed chat completion (Lyria 4): the prompt as the user's message, text
   * and audio asked (`modalities`), streamed, since the endpoint refuses an unstreamed request. The
   * audio arrives as base64 parts of `delta.audio.data`, joined in order and kept as received (an
   * MP3); the text parts of `delta.content` are the model's account of the piece. The cost is the
   * final chunk's `usage.cost`. A stream with no audio (a request Google blocks) fails at the cost
   * it reports, $0 when blocked; one with an error chunk fails the same way. A stream that ends
   * before `[DONE]` or a `stop` finish, finishes for another reason, or outruns the deadline
   * (`STREAM_DEADLINE_MS`) fails too, at the reservation unless it reported a cost. Each failure
   * keeps the generation's ID, so reconcile can settle it to the cost OpenRouter recorded.
   */
  async #streamedAudio(request: AudioRequest): Promise<AudioResult> {
    const { own, provider } = ownOptions(request.providerOptions);
    const label = "audio";
    const content =
      request.inputAudio === undefined || request.inputAudio.length === 0
        ? request.prompt
        : [
            { type: "text", text: request.prompt },
            ...request.inputAudio.map((input) => ({
              type: "input_audio",
              input_audio: {
                data: Buffer.from(input.bytes).toString("base64"),
                format: input.mediaType === "audio/mpeg" ? "mp3" : "wav",
              },
            })),
          ];
    const deadline = AbortSignal.timeout(this.#streamDeadlineMs);
    const read = await this.#guard(label, async () => {
      const response = await this.#request(
        label,
        "/chat/completions",
        {
          ...own,
          model: request.model,
          messages: [{ role: "user", content }],
          modalities: ["text", "audio"],
          stream: true,
          provider,
        },
        deadline,
      );
      const parts: string[] = [];
      let text = "";
      let cost: number | undefined;
      let id: unknown;
      let upstream: unknown;
      let failure: Record<string, unknown> | undefined;
      let finish: unknown;
      let done = false;
      let broken: string | undefined;
      try {
        if (response.body === null) throw new Error("no stream");
        const events = response.body
          .pipeThrough(new TextDecoderStream())
          .pipeThrough(new EventSourceParserStream());
        for await (const event of events) {
          if (event.data === "[DONE]") {
            done = true;
            break;
          }
          let chunk: unknown;
          try {
            chunk = JSON.parse(event.data);
          } catch {
            throw new Error("a stream chunk is not JSON");
          }
          if (!isRecord(chunk)) continue;
          id ??= chunk["id"];
          upstream ??= chunk["provider"];
          if (isRecord(chunk["error"])) failure = chunk["error"];
          cost = costOf(chunk["usage"]).costUsd ?? cost;
          const choices = Array.isArray(chunk["choices"]) ? chunk["choices"] : [];
          const choice = isRecord(choices[0]) ? choices[0] : {};
          finish = choice["finish_reason"] ?? finish;
          const delta = isRecord(choice["delta"]) ? choice["delta"] : {};
          if (typeof delta["content"] === "string") text += delta["content"];
          const audio = isRecord(delta["audio"]) ? delta["audio"]["data"] : undefined;
          if (typeof audio === "string") parts.push(audio);
        }
      } catch (error) {
        // Kept, not thrown: the failure below names the generation it broke off.
        broken = deadline.aborted
          ? `no finished answer within ${this.#streamDeadlineMs / 1000} s`
          : `a stream that broke off (${error instanceof Error ? error.message : String(error)})`;
      }
      return {
        parts,
        text,
        cost,
        id,
        upstream,
        failure,
        finish,
        done,
        broken,
        generation: response.headers.get("x-generation-id"),
      };
    });
    const bytes = new Uint8Array(Buffer.from(read.parts.join(""), "base64"));
    const ids = requestIdOf(read.id, read.generation);
    const costs = read.cost !== undefined ? { costUsd: read.cost } : {};
    const fail = (why: string, code?: unknown): never => {
      throw new ProviderError(`openrouter ${label}: ${request.model} returned ${why}`, {
        ...costs,
        ...(ids.requestIdSource === "provider" && { requestId: ids.requestId }),
        ...(typeof code === "string" && { providerCode: code }),
      });
    };
    if (read.failure !== undefined)
      fail(
        `an error in the stream: ${String(read.failure["message"] ?? read.failure["code"] ?? "unnamed")}`,
        read.failure["code"],
      );
    if (read.broken !== undefined) fail(read.broken);
    if (read.finish !== undefined && read.finish !== null && read.finish !== "stop")
      fail(`a stream that finished for "${String(read.finish)}", not "stop"`);
    if (!read.done && read.finish !== "stop") fail("a stream that ended before it finished");
    if (bytes.length === 0) fail("no audio");
    if (!mp3Signature(bytes)) fail("audio that is not an MP3");
    const description = read.text.trim();
    return {
      audio: { mediaType: "audio/mpeg", bytes },
      ...ids,
      ...costs,
      ...upstreamOf(read.upstream),
      ...(description !== "" && { description }),
    };
  }
}

/** The most channels a raw PCM answer may name: 7.1 surround. */
const MAX_PCM_CHANNELS = 8;

/**
 * Raw 16-bit little-endian PCM as a WAV, at the rate and channels its content type names
 * (`audio/pcm;rate=24000;channels=2`): a positive whole rate and 1 to 8 channels. Any other type,
 * or a missing or bad parameter, is refused rather than guessed.
 */
export function pcmWav(pcm: Uint8Array, contentType: string): { wav: Uint8Array; seconds: number } {
  const [type, ...params] = contentType.split(";").map((p) => p.trim().toLowerCase());
  const named = Object.fromEntries(params.map((p) => p.split("=") as [string, string]));
  // A parameter that is missing or empty reads as NaN, never as 0.
  const rate = named["rate"] ? Number(named["rate"]) : Number.NaN;
  const count = named["channels"] ? Number(named["channels"]) : Number.NaN;
  if (
    type !== "audio/pcm" ||
    !Number.isInteger(rate) ||
    rate < 1 ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > MAX_PCM_CHANNELS
  )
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
