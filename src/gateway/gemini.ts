import { randomUUID } from "node:crypto";
import type { GoogleGenAI } from "@google/genai";
import { BudgetExceededError } from "../budget.ts";
import { ProviderBlockedError, ProviderError } from "../errors.ts";
import { decodeWav } from "../media.ts";
import { importPeer } from "../peer.ts";
import { failureFacts, isQuotaRefusal, ProviderQuotaError } from "./failure.ts";
import type {
  AudioRequest,
  AudioResult,
  Billing,
  CallKind,
  GenerationProvider,
  ImageResult,
  VisionResult,
} from "./provider.ts";

/** The Gemini API's fixed endpoint; settings never move it. */
export const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";
/** Lyria 4's published price, in USD a song, whatever its length. */
export const LYRIA_USD_PER_SONG = 0.1;

/** The official SDK, an optional peer dependency: it pulls google-auth-library and protobufjs. */
export const GEMINI_SDK = "@google/genai";

type Sdk = typeof import("@google/genai");

/** The SDK, imported on first use. Not installed, it is exit 2 `not_ready` naming the install line. */
export function importGeminiSdk(
  load: () => Promise<Sdk> = () => import("@google/genai"),
): Promise<Sdk> {
  return importPeer(GEMINI_SDK, "gemini: its SDK", load);
}

const BLOCKING_FINISH_REASONS = new Set([
  "SAFETY",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "RECITATION",
]);

/**
 * The Gemini API's Lyria 4 music adapter. It uses the official SDK, given the injected guarded
 * `fetch`, the key explicitly (the SDK never reads the environment) and one attempt, so a paid call
 * is never repeated by the SDK. A song costs the published flat price.
 */
export class GeminiProvider implements GenerationProvider {
  readonly billing: Billing;
  readonly audioParameters = ["durationS"] as const;
  readonly #apiKey: string | undefined;
  readonly #keyEnv: string;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;
  readonly #sdk: (() => Promise<Sdk>) | undefined;
  #client: GoogleGenAI | undefined;

  constructor(options: {
    apiKey: string | undefined;
    keyEnv?: string;
    billing?: Omit<Billing, "hosts" | "readLimit" | "callCost">;
    /** Tests only: a loopback fixture. Settings never set it. */
    baseUrl?: string;
    fetch?: typeof fetch;
    /** Tests only: the SDK's import. */
    sdk?: () => Promise<Sdk>;
  }) {
    this.#apiKey = options.apiKey || undefined;
    this.#keyEnv = options.keyEnv ?? "GEMINI_API_KEY";
    this.#baseUrl = (options.baseUrl ?? GEMINI_BASE_URL).replace(/\/+$/, "");
    this.#fetch = options.fetch ?? fetch;
    this.#sdk = options.sdk;
    this.billing = {
      adapter: "gemini",
      providerId: "gemini",
      paid: true,
      settle: "reported",
      reconcile: "unavailable",
      ...options.billing,
      hosts: [new URL(this.#baseUrl).host],
    };
  }

  generateImage(): Promise<ImageResult> {
    return Promise.reject(new ProviderError("gemini's adapter serves audio only"));
  }

  analyzeImages(): Promise<VisionResult> {
    return Promise.reject(new ProviderError("gemini's adapter serves audio only"));
  }

  estimate(_request: AudioRequest, kind: CallKind): number {
    if (kind !== "audio") throw new ProviderError("gemini's adapter serves audio only");
    return LYRIA_USD_PER_SONG;
  }

  async generateAudio(request: AudioRequest): Promise<AudioResult> {
    const client = await this.#clientOrThrow();
    const { Modality } = await importGeminiSdk(this.#sdk);
    let response;
    try {
      // No duration or sample-rate field is sent: the kind's prompt states the duration. The
      // first live call (#482) confirms this request shape.
      response = await client.models.generateContent({
        model: request.model,
        contents: request.prompt,
        config: { responseModalities: [Modality.AUDIO], responseMimeType: "audio/wav" },
      });
    } catch (error) {
      throw this.#failure("music generation", error);
    }
    const part = response.candidates?.[0]?.content?.parts?.find(
      (p) => p.inlineData?.mimeType?.startsWith("audio/") && typeof p.inlineData.data === "string",
    );
    if (part === undefined) {
      const finish = response.candidates?.[0]?.finishReason;
      const reason =
        response.promptFeedback?.blockReason ??
        (finish !== undefined && BLOCKING_FINISH_REASONS.has(finish) ? finish : undefined);
      if (reason !== undefined) {
        throw new ProviderBlockedError(`gemini: the request was blocked (${reason})`);
      }
      throw new ProviderError("gemini: the response held no audio");
    }
    const bytes = new Uint8Array(Buffer.from(part.inlineData!.data!, "base64"));
    if (request.format !== undefined) checkFormat(request.model, bytes, request.format);
    const reported = response.responseId;
    return {
      audio: { mediaType: "audio/wav", bytes },
      costUsd: LYRIA_USD_PER_SONG,
      requestId: reported ?? randomUUID(),
      ...(reported === undefined && { requestIdSource: "local" as const }),
    };
  }

  /** Every Assetgrove process loads this adapter, so the SDK is imported only for a call. */
  async #clientOrThrow(): Promise<GoogleGenAI> {
    if (this.#apiKey === undefined) {
      throw new ProviderError(`gemini: no API key; set ${this.#keyEnv}`);
    }
    if (this.#client !== undefined) return this.#client;
    const { GoogleGenAI } = await importGeminiSdk(this.#sdk);
    this.#client ??= new GoogleGenAI({
      apiKey: this.#apiKey,
      httpOptions: {
        baseUrl: this.#baseUrl,
        fetch: this.#fetch,
        retryOptions: { attempts: 1 },
      },
    });
    return this.#client;
  }

  /** The error for a failed call: status and Google's status word, never the body or the key. */
  #failure(label: string, error: unknown): Error {
    if (error instanceof ProviderError || error instanceof BudgetExceededError) return error;
    const facts = failureFacts(error);
    const word = /"status"\s*:\s*"([A-Z_]{1,64})"/.exec(facts.message)?.[1];
    const code = word ?? undefined;
    const reason = [
      facts.status !== undefined ? `HTTP ${facts.status}` : "request failed",
      code !== undefined ? `code ${code}` : undefined,
    ]
      .filter((part) => part !== undefined)
      .join(", ");
    const message = `gemini ${label}: ${reason}`;
    if (isQuotaRefusal({ ...facts, ...(code !== undefined && { code }) })) {
      return new ProviderQuotaError(
        `refused: ${message}; the provider's own limit for this key is reached`,
        facts.status,
        code,
      );
    }
    return new ProviderError(message, {
      ...(facts.status !== undefined && { status: facts.status }),
      ...(code !== undefined && { providerCode: code }),
    });
  }
}

function checkFormat(
  model: string,
  bytes: Uint8Array,
  asked: { sampleRate: number; bitDepth: number; channels: number },
): void {
  let got: { rate: number; bits: string; channels: number };
  try {
    const wav = decodeWav(bytes);
    got = { rate: wav.sampleRate, bits: wav.bitDepth, channels: wav.channelCount };
  } catch {
    throw new ProviderError(
      `gemini: refused at intake: ${model} returned bytes that are not a WAV`,
    );
  }
  if (
    got.rate !== asked.sampleRate ||
    got.bits !== String(asked.bitDepth) ||
    got.channels !== asked.channels
  ) {
    throw new ProviderError(
      `gemini: refused at intake: ${model} returned ${got.rate} Hz, ${got.bits}-bit, ${got.channels} channels; the route asks ${asked.sampleRate} Hz, ${asked.bitDepth}-bit, ${asked.channels} channels`,
    );
  }
}
