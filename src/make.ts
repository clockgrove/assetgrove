import { renderScene } from "./audio/scene.ts";
import { pipedAac } from "./audio/scene-codecs.ts";
import { decodeAudio, encodeWav, frameCount } from "./audio/engine.ts";
import { speechForecastUsd, speechRequest } from "./speech.ts";
import { createHash } from "node:crypto";
import { DIGITAL_SOURCE_TYPES, markMedia, readRasterSourceType } from "./metadata.ts";
import { withoutMetadata } from "./image/file-metadata.ts";
import { sniffMediaType } from "./request.ts";
import { canonicalModel, CapRefused, gatewayCall } from "./make-gateway.ts";

export interface Media {
  bytes: Uint8Array;
  mediaType: string;
}
export interface Reference extends Media {
  role: "piece" | "style" | "layout";
  label?: string;
}
export interface Route {
  gateway: "vercel" | "openrouter" | "cloudflare";
  model: string;
  /** Conservative upper bound for this request, including references and output. */
  maxCostUsd: number;
}
export interface Voice {
  id: string;
  settings: { speed?: number };
}
export interface Request {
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
export interface ReadRequest<T> {
  picture: Media;
  painter: string;
  prompt: string;
  route: Route;
  maxOutputTokens: number;
  decode: (value: unknown) => T;
}
export interface PreparedCall {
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
}
export interface Answer {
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
  if (!call.route.model.trim() || (!provider && !ctx.apiKey?.trim()))
    return { ok: false, error: "invalid", costUsd: 0 };
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const inputs: Provenance["references"] = [];
  try {
    call.references = refs.map(({ role, label, mediaType, bytes }) => {
      const type = sniffMediaType(bytes);
      const clean = withoutMetadata(bytes, type);
      const mark = readRasterSourceType(bytes, type);
      const sent = mark ? markMedia(clean, type, mark) : clean;
      const sha256 = digest(bytes);
      const sentSha256 = sent === bytes ? sha256 : digest(sent);
      inputs.push({ role, label, mediaType, sha256, ...(sentSha256 !== sha256 && { sentSha256 }) });
      return { mediaType: type, bytes: sent };
    });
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

export async function make(request: Request, ctx: Context): Promise<Result<Media>> {
  const { kind, style, prompt, route, size, seed, durationS, references = [] } = request;
  if (kind === "speech") {
    const parsed = speechRequest.safeParse(request);
    if (!parsed.success) return { ok: false, error: "invalid", costUsd: 0 };
    const line = parsed.data;
    const forecast = speechForecastUsd(line.route, line.prompt, line.voice);
    if (forecast === undefined) return { ok: false, error: "invalid", costUsd: 0 };
    if (forecast > line.route.maxCostUsd) return { ok: false, error: "cap", costUsd: 0 };
    return run({ ...line, operation: "audio" }, ctx, [], ({ media }) => {
      if (media?.mediaType !== "audio/wav") throw new Error("expected speech WAV");
      const samples = decodeAudio(media.bytes);
      if (!frameCount(samples)) throw new Error("empty speech");
      return {
        mediaType: media.mediaType,
        bytes: markMedia(encodeWav(samples), media.mediaType, DIGITAL_SOURCE_TYPES.generated, {
          sourceOnly: true,
        }),
      };
    });
  }
  if (request.voice !== undefined) return { ok: false, error: "invalid", costUsd: 0 };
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

/** Ask independently. Only a literal JSON null means nothing was found. */
export async function readPicture<T>(
  request: ReadRequest<T>,
  ctx: Context,
): Promise<Result<T | null>> {
  const { picture, painter, prompt, route, maxOutputTokens, decode } = request;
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
      prompt: prompt + "\nReply with JSON only, or null if nothing is there.",
      route: { ...route },
      maxOutputTokens,
    },
    ctx,
    [{ ...picture, role: "piece" }],
    ({ text }) => {
      const value: unknown = JSON.parse(text ?? "");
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
