/**
 * The generation provider interface Assetgrove owns. The gateway adapter implements it; the
 * scripted provider implements it for tests. No provider SDK type appears here.
 */
import type { LanguageImageSettings } from "../image-model.ts";
import type { Reasoning } from "../make.ts";

export interface ImageInput {
  mediaType: string;
  bytes: Uint8Array;
}

export interface ImageRequest {
  model: string;
  prompt: string;
  /** Reference images; when present the model edits or follows them. */
  references: ImageInput[];
  /**
   * A mask of the region to edit, in Assetgrove's region convention: opaque, light pixels are the
   * region (src/regions.ts). Sent only to a provider whose adapter declares the `mask` capability.
   */
  mask?: ImageInput;
  size?: string;
  seed?: number;
  providerOptions?: Record<string, Record<string, unknown>>;
  /**
   * The typed per-call parameters the kind passed (src/call-parameters.ts), sent only to a
   * provider whose adapter declares each in `parameters`; the adapter maps them to its API.
   */
  output?: ImageOutputParameters;
  /**
   * Set only on a route to an image model served as a language model (`Route.imageModel`,
   * src/image-model.ts): the settings to send it. An adapter without such models ignores it.
   */
  languageImage?: LanguageImageSettings;
  /**
   * Set only on the labelled layout (a Gemini image route): the message in order, each part
   * a text or the reference at that index of `references`. `prompt` holds the text parts joined,
   * so an adapter that sends one prompt still sends every word.
   */
  parts?: ImagePart[];
}

/** One part of a labelled image request: text, or the reference at that index. */
export type ImagePart = { text: string } | { reference: number };

/** The typed per-call parameters as a provider receives them; the palette with its bytes. */
export interface ImageOutputParameters {
  size?: { width: number; height: number };
  tiling?: { x: boolean; y: boolean };
  palette?: { path: string; sha256: string; bytes: Uint8Array };
}

export interface SoundProvenance {
  voiceId?: string;
  codexVersion: string;
  pluginVersion: string;
  watermark: "SynthID";
}
export interface ProviderResult {
  sound?: SoundProvenance;
  requestId: string;
  /**
   * `local` when the provider reported no request ID and the adapter generated one, so a
   * fabricated ID is never mistaken for a traceable one. Absent means the provider reported it.
   */
  requestIdSource?: "provider" | "local";
  /** The cost the provider reported, in USD, when it reports one. */
  costUsd?: number;
  /**
   * With no `costUsd`: the adapter's own figure for the call, in USD, from its list price and what
   * came back. The call settles there (never above its reservation) as an estimate, which
   * reconcile settles to the provider's cost once it can be looked up.
   */
  estimateUsd?: number;
  /**
   * The credits the call consumed, in the provider's own unit, for a provider that meters in
   * credits; null when it reported no count for the call.
   */
  credits?: number | null;
  /** The seed the provider used, when it reports one. */
  seed?: number;
  /**
   * The provider plan the account was on when it made this output, when the adapter reads it (an
   * ElevenLabs tier). It replaces the route grant's `plan` in the call's record.
   */
  plan?: string;
  /** The token counts the provider reported for the call, when it reports them. */
  tokens?: TokenCounts;
  /**
   * Where a router sent the request (OpenRouter): the upstream provider it reports serving
   * it, when it reports one, and the data-collection setting the request carried.
   */
  upstream?: { provider?: string; dataCollection: "deny" };
  /** Text the model returned beside its output, when it returns some (Lyria's account of the piece). */
  description?: string;
}

/**
 * A call's token counts as the provider reported them: `output` counts every output token,
 * the image's and the `reasoning` (thinking) tokens included.
 */
export interface TokenCounts {
  input?: number;
  output?: number;
  reasoning?: number;
}

/** The output settings a provider reports it used for an image, each only when reported. */
export interface ReportedImageSettings {
  size?: string;
  quality?: string;
  background?: string;
  outputFormat?: string;
  /** The thinking level the model ran at, where the provider reports it. */
  thinkingLevel?: string;
}

const REPORTED_IMAGE_KEYS = [
  "size",
  "quality",
  "background",
  "outputFormat",
  "thinkingLevel",
] as const;

/**
 * The settings in a result's provider metadata: the first entry of the first vendor's `images`
 * array (the gateway's own entry skipped), each key kept only when it is a non-empty string.
 */
export function reportedImageSettings(metadata: unknown): ReportedImageSettings | undefined {
  if (typeof metadata !== "object" || metadata === null) return undefined;
  for (const [vendor, entry] of Object.entries(metadata)) {
    if (vendor === "gateway" || typeof entry !== "object" || entry === null) continue;
    const images: unknown = (entry as { images?: unknown }).images;
    const first: unknown = Array.isArray(images) ? images[0] : undefined;
    if (typeof first !== "object" || first === null) continue;
    const reported: ReportedImageSettings = {};
    for (const key of REPORTED_IMAGE_KEYS) {
      const value = (first as Record<string, unknown>)[key];
      if (typeof value === "string" && value !== "") reported[key] = value;
    }
    if (Object.keys(reported).length > 0) return reported;
  }
  return undefined;
}

export interface ImageResult extends ProviderResult {
  images: ImageInput[];
  /**
   * The settings the provider reports it made the first image with (OpenAI reports size, quality,
   * background and outputFormat per image); absent when it reports none.
   */
  reported?: ReportedImageSettings;
}

export interface VisionRequest {
  model: string;
  prompt: string;
  images: (ImageInput & { caption?: string })[];
  /** The route's provider options, passed to the provider as given. */
  providerOptions?: Record<string, Record<string, unknown>>;
  /**
   * Ask for a JSON answer through the provider's JSON response format, where the model supports
   * it; the openai-compatible adapter ignores it. The answer is still returned as text.
   */
  json?: true;
  /** JSON Schema for providers that support a structured vision response. */
  responseSchema?: Record<string, unknown>;
  /** Optional keys and maps need a non-strict schema on OpenAI-style endpoints. */
  sparseResponse?: true;
  /** The most output tokens, thinking included, the model may return; unset leaves the model's own. */
  maxOutputTokens?: number;
  /** How much the model thinks first; unset leaves the model's own. */
  reasoning?: Reasoning;
}

export interface VisionResult extends ProviderResult {
  finishReason?: string;
  text: string;
}

/** The kind of provider call; a provider made of several adapters bills each kind to one of them. */
export type CallKind =
  "image" | "vision" | "decide" | "model" | "rig" | "animate" | "audio" | "video";

export interface SpeechRequest {
  audioGuidance?: number;
  durationS?: number;
  seed?: number;
  delivery?: string;
  language?: string;
  model: string;
  prompt: string;
  voice: import("../make.ts").Voice;
}

/**
 * One audio generation (docs/extensions.md). The typed parameters are the closed set a kind
 * may pass (src/audio-parameters.ts); `seed` is sent only on a route that has one. Every route is
 * asked for WAV, and core refuses any other result at intake.
 */
export interface AudioRequest {
  audioGuidance?: number;
  sections?: import("../audio-parameters.ts").AudioParameters["sections"];
  model: string;
  prompt: string;
  /** The requested duration in seconds; the provider chooses one when absent. */
  durationS?: number;
  seed?: number;
  /** How closely the output follows the prompt, 0 to 1, where the provider has such a control. */
  promptInfluence?: number;
  providerOptions?: Record<string, Record<string, unknown>>;
  /** Audio the model is given beside the prompt (an edit's parent, a reference), in order. */
  inputAudio?: Array<{ mediaType: string; bytes: Uint8Array }>;
}

/** One audio file given to an audio call: a WAV or an MP3, with the hash that keys and records it. */
export interface AudioInputFile {
  role: "parent" | "reference";
  path: string;
  mediaType: "audio/wav" | "audio/mpeg";
  bytes: Uint8Array;
  sha256: string;
}

export interface AudioResult extends ProviderResult {
  speechMarks?: import("../make.ts").SpeechMarks;
  /** The audio file, which core accepts only as a WAV or an MP3. */
  audio: ImageInput;
}

/** One image-to-video generation: the first frame, and the last when the clip must end on it. */
export interface VideoRequest {
  aspectRatio?: `${number}:${number}`;
  model: string;
  prompt: string;
  firstFrame: ImageInput;
  lastFrame?: ImageInput;
  durationS?: number;
  seed?: number;
  providerOptions?: Record<string, Record<string, unknown>>;
}

export interface VideoResult extends ProviderResult {
  /** The clip's bytes and media type, for example video/mp4. */
  video: ImageInput;
}

/** The route a provider's account is checked for: the operation, its model and options. */
export interface AccountRoute {
  operation: string;
  model: string;
  providerOptions?: Record<string, Record<string, unknown>>;
}

/** What a provider's account check read; spends nothing. */
export interface AccountReading {
  /** The account's plan or tier, as the provider names it. */
  plan: string;
  /** Where the reading came from, for example `elevenlabs subscription`. */
  source: string;
  /**
   * Why the plan does not allow the route (a free tier, a sample rate above the tier); absent when
   * it does. Core refuses the route with it, exit 2 `route_unavailable`, before any reservation.
   */
  refused?: string;
}

/** What the provider reports about the money its key can still spend. */
export interface LimitReading {
  /** The balance the provider reports, in USD; absent when it cannot be priced. */
  balanceUsd?: number;
  /** The balance in the provider's own unit, when that is not USD (Tripo credits). */
  balance?: number;
  unit?: string;
  /** Where the reading came from, for example `gateway credits`. */
  source: string;
  /**
   * The key's own spending limit, where the provider reports one (OpenRouter's `GET /key`): its
   * amount in USD (null: the key has none), the period it resets on (`daily`, `weekly`, `monthly`,
   * or `none` for a limit that never resets), what the key has used and what it has left.
   */
  keyLimit?: {
    usd: number | null;
    period: string;
    usedUsd: number;
    remainingUsd?: number;
    /**
     * Which budget bounds the key first, when it is not the key's own limit (a guardrail's or a
     * workspace's): `usd` and `period` are then that budget's.
     */
    scope?: string;
    /** The key has spent on its own provider keys (BYOK), which that budget does not count. */
    byokUncounted?: boolean;
  };
}

/** A declared limit at the provider, as settings hold it (`providers.<id>.limit`). */
export interface DeclaredLimit {
  kind: string;
  usd?: number;
  period?: string;
  acceptUnlimited?: boolean;
}

/**
 * What a provider instance costs, declared by its adapter (src/providers/adapter.ts), never by a
 * provider's name: the hosts it reaches, where a call's cost comes from (`settle`), whether it can
 * be looked up later (`reconcile`), the limit the developer declared and how to read the
 * provider's own balance. Whether its calls are paid is core's decision (`paid`).
 */
export interface Billing {
  /** The adapter id, for example `vercel-ai-gateway`. */
  adapter: string;
  /** The settings id of the provider instance. */
  providerId: string;
  /**
   * Decided by core, never by the adapter: `createProvider` replaces the adapter's value with
   * `corePaid` (paid unless the settings entry is `free` on a loopback `baseURL`).
   */
  paid: boolean;
  /** The hosts its calls reach. */
  hosts: string[];
  /** The limit declared in settings, when one is. */
  limit?: DeclaredLimit;
  /** Reads the provider's balance; spends nothing. Absent where the provider offers no reading. */
  readLimit?: () => Promise<LimitReading>;
  /**
   * Where a call's cost comes from when it settles: `reported`, the cost the provider reports in
   * the result (`ProviderResult.costUsd`; the reservation when it reports none), or `declared`,
   * the amount reserved: the route's estimate, which is the ceiling, or the provider's lower
   * `estimate`.
   */
  settle: "reported" | "declared";
  /** Whether a call's cost can be looked up later by its request ID (`callCost`), or not at all. */
  reconcile: "lookup" | "unavailable";
  /**
   * The provider's own cost of one call, in USD, by the request ID it returned; spends nothing.
   * Undefined while the provider has not reported it yet (the lookup stays pending); null for an ID
   * the provider can never look up. Present only where `reconcile` is `lookup`.
   */
  callCost?: (requestId: string) => Promise<number | null | undefined>;
  /**
   * The credits one call consumed, by its request ID, for a provider that meters in credits;
   * spends nothing. Undefined while the provider has not reported them yet; null when it never will.
   */
  callCredits?: (requestId: string) => Promise<number | null | undefined>;
}

/** A queued job's state as its provider reports it. */
export type JobStatus = "queued" | "running" | "done" | "failed" | "unknown";

/**
 * A call a provider serves as a queued job (design section 9). Core journals the job's key before
 * `submit` and its handle right after, polls `status` and collects `result`, so a run that dies
 * while the job runs adopts the same job when it resumes instead of paying for another.
 */
export interface JobProvider<Request, Result> {
  /** Provider API generation needed to resume this job. */
  journalVersion?: string;
  /** A private receipt is local to one submission, even across identical run directories. */
  releaseReceipt?(key: string): Promise<void>;
  /**
   * True when submitting a key the provider already has returns that key's job rather than a new
   * one: a resumed run whose journal lost the handle submits again with the same key.
   */
  readonly dedupesByKey?: boolean;
  /**
   * Whether this request is served as a job; every request of the kind when absent. A request it
   * declines is one direct call (a provider whose models differ, such as Stable Audio 2.5 and 3.0).
   */
  serves?(request: Request): boolean;
  /** Submits the job and returns its handle. `key` names the attempt (run, call and attempt). */
  submit(request: Request, options: { key: string }): Promise<string>;
  /** The job's state; spends nothing. */
  status(handle: string): Promise<JobStatus>;
  /** A finished job's result. Core passes the request the job was submitted with. */
  result(handle: string, request: Request): Promise<Result>;
  /** Cancels a job. Core does not call it: a stopped run leaves its job running and journaled. */
  cancel?(handle: string): Promise<void>;
  /** The handle of the job submitted with `key`, or undefined when the provider has none. */
  find?(key: string): Promise<string | undefined>;
}

/** Each call kind's request and result. */
export interface CallTypes {
  image: [ImageRequest, ImageResult];
  vision: [VisionRequest, VisionResult];
  decide: [DecisionRequest, DecisionResult];
  model: [ModelRequest, ModelResult];
  rig: [RigRequest, ModelResult];
  animate: [AnimateRequest, ModelResult];
  audio: [AudioRequest, AudioResult];
  video: [VideoRequest, VideoResult];
}

/** The call kinds a provider serves as jobs. */
export type ProviderJobs = { [K in CallKind]?: JobProvider<CallTypes[K][0], CallTypes[K][1]> };

export interface GenerationProvider {
  /** What its calls cost and where they go, from its adapter. */
  readonly billing: Billing;
  /**
   * False on a stand-in whose images are fixtures rather than made to the request (the scripted
   * provider, unless its script asks): its image calls record what they asked and got, and compare
   * nothing. Every other provider's are compared.
   */
  readonly outputChecked?: boolean;
  /**
   * The typed per-call parameters it maps (src/call-parameters.ts), read when it is called
   * directly rather than through a provider set (which reads its adapter's). None when absent.
   */
  readonly parameters?: readonly ("size" | "tiling" | "palette")[];
  /**
   * The audio call parameters it maps (src/audio-parameters.ts), read when it is called directly
   * rather than through a provider set (which reads its adapter's). None when absent.
   */
  readonly audioParameters?: readonly import("../audio-parameters.ts").AudioParameterName[];
  /** The kinds of call served as queued jobs; a kind not listed is one direct call. */
  readonly jobs?: ProviderJobs;
  /** The billing of one kind of call, for a provider made of several adapters. */
  billingFor?(kind: CallKind): Billing;
  /**
   * What this call will cost, in USD; spends nothing. Core calls it after the spend is confirmed
   * and before reserving, and reserves the lower of it and the route's estimate (the ceiling): it
   * can only lower a reservation. An estimate above the ceiling refuses the call before any spend.
   */
  estimate?(request: CallTypes[CallKind][0], kind: CallKind): number | Promise<number>;
  generateImage(request: ImageRequest): Promise<ImageResult>;
  analyzeImages(request: VisionRequest): Promise<VisionResult>;
  /** A typed decision (Score, Boolean or Choice); providers without decision models leave it out. */
  decide?(request: DecisionRequest): Promise<DecisionResult>;
  /** Image-to-3D: a textured model from reference images. Providers without 3D leave it out. */
  generateModel?(request: ModelRequest): Promise<ModelResult>;
  /** Rigs a model the provider made earlier (by its handle) for a gait. */
  rigModel?(request: RigRequest): Promise<ModelResult>;
  /**
   * Retargets library clips onto a rigged model (by its handle). The result holds the requested
   * clips' animations; Assetgrove sends one clip per call and reads no animation names.
   */
  animateModel?(request: AnimateRequest): Promise<ModelResult>;
  generateSpeech?(request: SpeechRequest): Promise<AudioResult>;
  /** One audio generation. Providers without the `audio` capability leave it out. */
  generateAudio?(request: AudioRequest): Promise<AudioResult>;
  /** One image-to-video generation. Providers without the `video` capability leave it out. */
  generateVideo?(request: VideoRequest): Promise<VideoResult>;
  /**
   * Reads the account's plan and checks that it allows the route (with no route: that it allows
   * any of the adapter's calls); spends nothing. A refusal is a reading with `refused` set.
   * Core calls it at plan and `doctor`; providers whose plan cannot limit a route leave it out.
   */
  checkAccount?(route?: AccountRoute): Promise<AccountReading>;
}

/** Reference views for image-to-3D, by the view each image shows. */
export interface ModelView extends ImageInput {
  /**
   * `front`, `left`, `back` or `right` (the character's own side), else `three-quarter`, `sheet`
   * or `detail` (src/model3d/views.ts).
   */
  view: string;
}

export interface ModelRequest {
  model: string;
  /** Reference images; with several named views the provider may build from all of them. */
  views: ModelView[];
  prompt?: string;
  seed?: number;
  /** The target's triangle budget; a provider that can limit its mesh should stay within it. */
  maxTriangles?: number;
  providerOptions?: Record<string, Record<string, unknown>>;
}

export interface RigRequest {
  model: string;
  /** The provider's handle of the model to rig. */
  source: string;
  /** The rig the provider fits, for example `quadruped` or `biped`. */
  rigType: string;
  providerOptions?: Record<string, Record<string, unknown>>;
}

export interface AnimateRequest {
  model: string;
  /** The provider's handle of the rigged model. */
  source: string;
  /** Library clip IDs; Assetgrove sends one per call so the result's animation is that clip's. */
  clips: string[];
  providerOptions?: Record<string, Record<string, unknown>>;
}

export interface ModelResult extends ProviderResult {
  /** An opaque handle a later call (rig, animate) passes back to the same provider. */
  handle: string;
  /** The model as binary glTF. */
  glb: Uint8Array;
  /**
   * For an animate call: the index, in `glb`, of each requested library clip's animation. An
   * adapter that cannot tell leaves it out.
   */
  animations?: Record<string, number>;
}

/**
 * A typed decision question. `score` asks for a position on ordered levels (indexed from zero);
 * `boolean` asks for the probability that the statement is true; `choice` asks which one of the
 * named options holds (each name with what it means).
 */
export type DecisionQuestion =
  | { type: "score"; instructions: string; levels: string[] }
  | { type: "boolean"; instructions: string; whenTrue?: string; whenFalse?: string }
  | { type: "choice"; instructions: string; options: Record<string, string> };

export interface DecisionRequest {
  model: string;
  /** Text state given before the images. */
  prompt: string;
  /** Images, in the order the prompt names them. */
  images: ImageInput[];
  question: DecisionQuestion;
  /** The operation the decision is for (`identity`, `prompt-policy`); adapters may ignore it. */
  operation?: string;
}

export type DecisionAnswer =
  | {
      type: "score";
      /** Fractional position in `[0, levels.length - 1]`. */
      score: number;
      /** Probability per level index, when the model reports a distribution. */
      probabilities?: Record<string, number>;
    }
  | {
      type: "boolean";
      /** The model's probability that the statement is true. */
      probability: number;
    }
  | {
      type: "choice";
      /** The option chosen: one of the question's option names. */
      choice: string;
      /** Probability per option name, when the model reports one. */
      probabilities?: Record<string, number>;
    };

export interface DecisionResult extends ProviderResult {
  answer: DecisionAnswer;
  /** The provider's own confidence statistic for the answer, when it reports one. */
  confidence?: number;
  /**
   * How the answer was made: a decision model's typed answer (`decision-model`), or a chat model's
   * answer constrained by structured output (`structured-output`).
   */
  decisionSource?: DecisionSource;
}

export type DecisionSource = "decision-model" | "structured-output";
