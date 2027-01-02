import {
  samples,
  speechCeiling,
  speechRequest as checkRequest,
  scriptData,
  readComparison,
} from "./audio/speech-line.ts";

import { renderScene } from "./audio/scene.ts";
import { pipedAac } from "./audio/scene-codecs.ts";
import { decodeAudio, encodeWav, frameCount } from "./audio/engine.ts";
import { z } from "zod";
import { alignSpeech } from "./audio/speech-timing.ts";
import {
  voiceMessage,
  speechForecastUsd,
  speechRequest,
  consistentCast,
  makeCastSchema,
  speakerSchema,
  maxLines,
  direction,
  unsupported,
  languageWarning,
} from "./speech.ts";
import { createHash } from "node:crypto";
import { DIGITAL_SOURCE_TYPES, markMedia, readRasterSourceType } from "./metadata.ts";
import { withoutMetadata } from "./image/file-metadata.ts";
import { sniffMediaType } from "./request.ts";
import { acceptsComplexity, isOpenAIImage, retiredOpenAIImage } from "./openai-image.ts";
import { canonicalModel, CapRefused, gatewayCall } from "./make-gateway.ts";

export interface Media {
  bytes: Uint8Array;
  mediaType: string;
}
export interface Reference extends Media {
  role: "piece" | "style" | "layout";
  label?: string;
}
const imageQualities = ["low", "medium", "high", "xhigh", "max", "auto"] as const;
const imageFormats = ["png", "jpeg", "webp"] as const;

export interface Route {
  gateway: "vercel" | "openrouter" | "cloudflare";
  model: string;
  /** Conservative upper bound for this request, including references and output. */
  maxCostUsd: number;
  /** OpenAI images on Vercel. Planning (complexity) requires GPT Image 2.6. */
  quality?: (typeof imageQualities)[number];
  complexity?: "low" | "medium" | "high";
  outputFormat?: (typeof imageFormats)[number];
}

function validImageOptions({ route, operation }: PreparedCall): boolean {
  const { quality, complexity, outputFormat } = route;
  if (quality === undefined && complexity === undefined && outputFormat === undefined) return true;
  const model = route.model.trim();
  return (
    operation === "image" &&
    route.gateway === "vercel" &&
    isOpenAIImage(model) &&
    (quality === undefined || imageQualities.includes(quality)) &&
    (complexity === undefined || acceptsComplexity(model, complexity)) &&
    (outputFormat === undefined || imageFormats.includes(outputFormat))
  );
}

export interface Voice {
  id: string;
  settings: { speed?: number };
}
export interface Request {
  auditionedLanguages?: readonly string[];
  language?: string;
  delivery?: string;
  voice?: Voice;
  kind:
    | "image"
    | "sound-effect"
    | "ambience"
    | "music"
    | "speech"
    | { name: string; output: "image" | "audio" | "custom" };
  prompt: string;
  style?: string;
  references?: readonly Reference[];
  route: Route;
  size?: string;
  seed?: number;
  durationS?: number;
}
/** The AI SDK's portable levels. A model without the asked level uses its nearest one. */
export type Reasoning = "minimal" | "low" | "medium" | "high";
export interface ReadRequest<T> {
  picture: Media;
  painter: string;
  prompt: string;
  route: Route;
  maxOutputTokens: number;
  /** How much the reader thinks before it answers. Unset leaves the model's own. */
  reasoning?: Reasoning;
  decode: (value: unknown) => T;
}
export interface PreparedCall {
  language?: string;
  delivery?: string;
  voice?: Voice;
  operation: "image" | "audio" | "vision" | "custom";
  kind: string;
  prompt: string;
  route: Route;
  references: readonly Media[];
  size?: string;
  seed?: number;
  durationS?: number;
  maxOutputTokens?: number;
  reasoning?: Reasoning;
}
export interface Answer {
  finishReason?: string;
  speechMarks?: SpeechMarks;
  requestId: string;
  requestIdSource?: "provider" | "local";
  costUsd?: number;
  seed?: number;
  media?: Media;
  text?: string;
}
export interface Context {
  signal: AbortSignal;
  capUsd: number;
  now: () => Date;
  apiKey?: string;
  accountId?: string;
  /** Optional Vercel gateway endpoint, e.g. for a caller's relay. */
  baseURL?: string;
  fetch?: typeof fetch;
  provider?: (call: PreparedCall, signal: AbortSignal) => Promise<Answer>;
}
export type Cost = number | "unknown";
export interface Provenance extends Omit<PreparedCall, "references"> {
  references: {
    role: string;
    label?: string;
    mediaType: string;
    sha256: string;
    sentSha256?: string;
  }[];
  time: string;
  requestId: string;
  requestIdSource: "provider" | "local";
  reportedSeed?: number;
  costUsd: Cost;
}
export type Result<T> =
  | { ok: true; value: T; provenance: Provenance; costUsd: Cost }
  | {
      ok: false;
      message?: string;
      unsupported?: "language" | "delivery";
      error: "invalid" | "cap" | "aborted" | "provider" | "output";
      costUsd: Cost;
      requestId?: string;
    };

function cost(amount: unknown): Cost {
  return typeof amount === "number" && Number.isFinite(amount) && amount >= 0 ? amount : "unknown";
}

async function run<T>(
  request: Omit<PreparedCall, "references">,
  ctx: Context,
  refs: readonly Reference[],
  finish: (answer: Answer) => T,
  audio?: { original: Uint8Array; sent: Media },
): Promise<Result<T>> {
  const { signal, capUsd, now, provider } = ctx;
  const call: PreparedCall = { ...request, references: [] };
  const maximum = call.route.maxCostUsd;
  if (signal.aborted) return { ok: false, error: "aborted", costUsd: 0 };
  if (
    !Number.isFinite(capUsd) ||
    capUsd < 0 ||
    !Number.isFinite(maximum) ||
    maximum <= 0 ||
    maximum > capUsd
  )
    return { ok: false, error: "cap", costUsd: 0 };
  if (
    !validImageOptions(call) ||
    retiredOpenAIImage(call.route.model) ||
    !call.route.model.trim() ||
    (!provider && !ctx.apiKey?.trim())
  )
    return { ok: false, error: "invalid", costUsd: 0 };
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const inputs: Provenance["references"] = [];
  try {
    if (audio) {
      const sha256 = digest(audio.original);
      const sentSha256 = digest(audio.sent.bytes);
      inputs.push({
        role: "piece",
        mediaType: audio.sent.mediaType,
        sha256,
        ...(sentSha256 !== sha256 && { sentSha256 }),
      });
      call.references = [audio.sent];
    } else {
      call.references = refs.map(({ role, label, mediaType, bytes }) => {
        const type = sniffMediaType(bytes);
        const clean = withoutMetadata(bytes, type);
        const mark = readRasterSourceType(bytes, type);
        const sent = mark ? markMedia(clean, type, mark) : clean;
        const sha256 = digest(bytes);
        const sentSha256 = sent === bytes ? sha256 : digest(sent);
        inputs.push({
          role,
          label,
          mediaType,
          sha256,
          ...(sentSha256 !== sha256 && { sentSha256 }),
        });
        return { mediaType: type, bytes: sent };
      });
    }
  } catch {
    return { ok: false, error: "invalid", costUsd: 0 };
  }
  const time = now().toISOString();
  if (signal.aborted) return { ok: false, error: "aborted", costUsd: 0 };
  // A replacement provider need not cooperate with cancellation.
  const submission = { submitted: !!provider };
  const cancelled = Promise.withResolvers<undefined>();
  const stop = () => cancelled.resolve(undefined);
  signal.addEventListener("abort", stop, { once: true });
  try {
    const answer = await Promise.race([
      cancelled.promise,
      provider ? provider(call, signal) : gatewayCall(call, ctx, submission),
    ]);
    if (!answer)
      return { ok: false, error: "aborted", costUsd: submission.submitted ? "unknown" : 0 };
    const costUsd = cost(answer.costUsd);
    const requestId = answer.requestId;
    try {
      const value = finish(answer);
      return {
        ok: true,
        value,
        costUsd,
        provenance: {
          ...call,
          references: inputs,
          time,
          requestId,
          requestIdSource: answer.requestIdSource ?? "provider",
          reportedSeed: answer.seed,
          costUsd,
        },
      };
    } catch {
      return { ok: false, error: "output", costUsd, requestId };
    }
  } catch (error) {
    const failure = error as { costUsd?: unknown; requestId?: string };
    if (error instanceof CapRefused) return { ok: false, error: "cap", costUsd: 0 };
    return {
      ok: false,
      error: signal.aborted ? "aborted" : "provider",
      costUsd: submission.submitted ? cost(failure?.costUsd) : 0,
      requestId: failure?.requestId,
    };
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

const roles = {
  piece: "Subject identity. Keep this piece recognizable.",
  style: "Painting style only. Follow its rendering, not its subjects.",
  layout: "Exact layout. Paint this, move nothing. Keep every piece in its position.",
};

export interface SpeechCast {
  route: Route;
  voice: Voice;
  auditionedLanguages: string[];
}
export interface SpeechMarks {
  unit: "word" | "phrase";
  segments: { words: string; start: number; end: number }[];
}
export interface SpeechTiming extends SpeechMarks {
  source: "aligned" | "provider";
  start: number;
  end: number;
}
export interface SpeechMedia extends Media {
  cast: SpeechCast;
  timing: SpeechTiming;
  durationS: number;
  warning?: "not-auditioned-in-language";
}
export interface ConversationLine {
  speaker: string;
  prompt: string;
  cast: SpeechCast;
  language?: string;
  delivery?: string;
}
type Failure = Extract<Result<never>, { ok: false }>;
const invalid: Failure = { ok: false, error: "invalid", costUsd: 0 };
const overCap: Failure = { ok: false, error: "cap", costUsd: 0 };

function prepareSpeech(request: Request) {
  const parsed = speechRequest.safeParse(request);
  if (!parsed.success) return invalid;
  const { auditionedLanguages, ...line } = parsed.data;
  const message = voiceMessage(line.route.gateway, line.route.model, line.voice.id);
  if (message) return { ...invalid, message };
  const feature = unsupported(line.route, line);
  if (feature) return { ...invalid, unsupported: feature } satisfies Failure;
  const forecast = speechForecastUsd(line.route, line.prompt, line.voice, line.route.maxCostUsd);
  if (forecast === undefined) return invalid;
  if (line.route.maxCostUsd <= 0 || forecast > line.route.maxCostUsd) return overCap;
  const cast = {
    route: line.route,
    voice: line.voice,
    auditionedLanguages: auditionedLanguages ?? (line.language ? [line.language] : []),
  };
  return { ok: true as const, line, cast };
}

function speak(
  prepared: Extract<ReturnType<typeof prepareSpeech>, { ok: true }>,
  ctx: Context,
  offset = 0,
): Promise<Result<SpeechMedia>> {
  const { line, cast } = prepared;
  return run({ ...line, operation: "audio" }, ctx, [], ({ media, speechMarks }) => {
    if (media?.mediaType !== "audio/wav") throw new Error("expected speech WAV");
    const samples = decodeAudio(media.bytes);
    return {
      cast,
      ...languageWarning(line.language, cast.auditionedLanguages),
      timing: alignSpeech(samples, line.prompt, offset, speechMarks),
      durationS: frameCount(samples) / samples.sampleRate,
      mediaType: media.mediaType,
      bytes: markMedia(encodeWav(samples), media.mediaType, DIGITAL_SOURCE_TYPES.generated, {
        sourceOnly: true,
      }),
    };
  });
}

export interface SpokenLine extends SpeechMedia {
  speaker: string;
  words: string;
  offset: number;
  provenance: Provenance;
}

/** Each clip retains its own receipt. Times are relative to gapless playback in list order. */
export async function speakConversation(
  lines: readonly ConversationLine[],
  ctx: Context,
): Promise<Failure | { ok: true; value: SpokenLine[]; costUsd: Cost }> {
  const parsed = z
    .array(
      z.strictObject({
        speaker: speakerSchema,
        prompt: z.string(),
        cast: makeCastSchema.required({ auditionedLanguages: true }),
        ...direction,
      }),
    )
    .min(1)
    .max(maxLines)
    .safeParse(lines);
  if (!parsed.success || !consistentCast(parsed.data)) return invalid;
  const plans = [];
  let maximum = 0;
  for (const { speaker, cast, ...options } of parsed.data) {
    if (!ctx.provider && cast.route.gateway !== parsed.data[0]!.cast.route.gateway) return invalid;
    const plan = prepareSpeech({ kind: "speech", ...cast, ...options });
    if (!plan.ok) return plan;
    if (plan.line.route.maxCostUsd > ctx.capUsd) return overCap;
    maximum += plan.line.route.maxCostUsd;
    plans.push({ speaker, plan });
  }
  if (maximum > ctx.capUsd + 1e-9) return overCap;
  let costUsd: Cost = 0;
  let offset = 0;
  const value: SpokenLine[] = [];
  for (const { speaker, plan } of plans) {
    const result = await speak(plan, ctx, offset);
    costUsd =
      costUsd === "unknown" || result.costUsd === "unknown" ? "unknown" : costUsd + result.costUsd;
    if (!result.ok) return { ...result, costUsd };
    value.push({
      ...result.value,
      speaker,
      words: plan.line.prompt,
      offset,
      provenance: result.provenance,
    });
    offset += result.value.durationS;
    if (
      typeof result.costUsd === "number" &&
      result.costUsd > plan.line.route.maxCostUsd &&
      value.length < plans.length
    )
      return { ...overCap, costUsd };
  }
  return { ok: true, value, costUsd };
}

export function make(
  request: Request & { kind: "speech" },
  ctx: Context,
): Promise<Result<SpeechMedia>>;
export function make(request: Request, ctx: Context): Promise<Result<Media>>;
export async function make(request: Request, ctx: Context): Promise<Result<Media>> {
  const { kind, style, prompt, route, size, seed, durationS, references = [] } = request;
  if (kind === "speech") {
    const plan = prepareSpeech(request);
    return plan.ok ? speak(plan, ctx) : plan;
  }
  if (
    request.voice !== undefined ||
    request.language !== undefined ||
    request.delivery !== undefined ||
    request.auditionedLanguages !== undefined
  )
    return invalid;
  const operation = typeof kind === "object" ? kind.output : kind === "image" ? "image" : "audio";
  if (
    (operation === "custom" && !ctx.provider) ||
    references.some((r) => !Object.hasOwn(roles, r.role)) ||
    (operation === "audio" && references.length > 0)
  )
    return { ok: false, error: "invalid", costUsd: 0 };
  const instructions = references.map(
    (r, i) => `Reference ${i + 1}: ${roles[r.role]}${r.label ? " " + r.label : ""}`,
  );
  if (style) instructions.push(`Style: ${style}`);
  instructions.push(prompt);
  return run(
    {
      operation,
      kind: typeof kind === "object" ? kind.name : kind,
      prompt: instructions.join("\n"),
      route: { ...route },
      size,
      seed,
      durationS,
    },
    ctx,
    references,
    ({ media }) => {
      if (!media) throw new Error("missing media");
      return {
        mediaType: media.mediaType,
        bytes: markMedia(media.bytes, media.mediaType, DIGITAL_SOURCE_TYPES.generated, {
          sourceOnly: true,
        }),
      };
    },
  );
}

export type SpeechComparison = { transcript: string } & (
  | { status: "pass" | "unclear"; reason?: never }
  | { status: "mismatch"; reason: string }
);

/** Send the script and a mono WAV for a single comparison. */
export async function checkSpeech(
  input: { wav: Uint8Array; script: string },
  ctx: Context,
): Promise<
  Result<SpeechComparison> | { ok: true; value: SpeechComparison; costUsd: 0; provenance?: never }
> {
  if (ctx.signal.aborted) return { ok: false, error: "aborted", costUsd: 0 };
  try {
    const data = scriptData(input.script);
    const pcm = await samples(input.wav);
    if (ctx.signal.aborted) return { ok: false, error: "aborted", costUsd: 0 };
    if (!pcm) return { ok: true, value: readComparison(), costUsd: 0 };
    const { model, prompt, maxOutputTokens, reasoning, images } = checkRequest(pcm, data);
    const maxCostUsd = speechCeiling(pcm.length, data);
    return run<SpeechComparison>(
      {
        operation: "vision",
        kind: "transcribe",
        reasoning,
        prompt,
        maxOutputTokens,
        route: { gateway: "vercel", model, maxCostUsd },
      },
      ctx,
      [],
      ({ text, costUsd, finishReason }) => {
        if (cost(costUsd) !== "unknown" && costUsd! > maxCostUsd)
          throw new Error("Speech check exceeded reservation");
        return readComparison(text, finishReason);
      },
      { original: input.wav, sent: images[0]! },
    );
  } catch {
    return invalid;
  }
}

/** Ask independently. Only a literal JSON null means nothing was found. */
export async function readPicture<T>(
  request: ReadRequest<T>,
  ctx: Context,
): Promise<Result<T | null>> {
  const { picture, painter, prompt, route, maxOutputTokens, reasoning, decode } = request;
  if (
    !painter.trim() ||
    canonicalModel(route.model) === canonicalModel(painter) ||
    !Number.isSafeInteger(maxOutputTokens) ||
    maxOutputTokens < 1
  )
    return { ok: false, error: "invalid", costUsd: 0 };
  return run(
    {
      operation: "vision",
      kind: "vision",
      prompt:
        prompt +
        "\nReply with JSON only. Reply with just null only when the picture shows nothing of what is asked.",
      route: { ...route },
      maxOutputTokens,
      ...(reasoning !== undefined && { reasoning }),
    },
    ctx,
    [{ ...picture, role: "piece" }],
    ({ text }) => {
      // Some models put their JSON in a Markdown code block, even when told not to.
      const json = (text ?? "").trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, "$1");
      const value: unknown = JSON.parse(json);
      return value === null ? null : decode(value);
    },
  );
}

export type SceneFormat = "wav" | "mp3" | "vorbis" | "opus" | "aac";
export interface ScenePart {
  id: string;
  file: string;
  role: "speech" | "effect" | "bed";
  start: number | { after: string };
  levelDb?: number;
  pan?: number;
  /** Optional mono-compatible placement cue, combined with pan and distanceM. */
  direction?: "front" | "back" | "above" | "below";
  distanceM?: number;
  speaker?: string;
  words?: string;
  name?: string;
  provenance?: unknown;
}
export interface Scene {
  parts: ScenePart[];
  formats?: SceneFormat[];
}
export interface SceneProfile {
  sampleRate?: number;
  bitDepth?: string;
  loudness: { target: number; tolerance: number; truePeakCeiling: number; encoderHeadroom: number };
  delivery?: { formats?: SceneFormat[] };
}
export interface SceneResult {
  outputs: (Media & { format: SceneFormat; sha256: string })[];
  transcript: {
    id: string;
    start: number;
    end: number;
    speaker?: string;
    words?: string;
    name?: string;
  }[];
  missing: { id: string; field: "speaker" | "words" | "name" }[];
  provenance: {
    engine: { name: string; version: string };
    digitalSourceType: string;
    profile: SceneProfile;
    parts: (ScenePart & { sha256: string; startFrame: number; endFrame: number })[];
    gainDb: number;
    lufs: number;
    truePeak: number;
    costUsd: 0;
  };
}

/** Mix file keys from the caller's byte map. Only AAC uses the supplied FFmpeg executable. */
export async function mixScene(
  scene: Scene,
  files: ReadonlyMap<string, Uint8Array>,
  profile: SceneProfile,
  options: { signal: AbortSignal; ffmpeg?: string },
): Promise<SceneResult> {
  const { signal, ffmpeg } = options;
  return renderScene(
    scene,
    (file) => files.get(file),
    profile,
    signal,
    ffmpeg ? pipedAac(ffmpeg, signal) : undefined,
  );
}
