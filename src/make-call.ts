import { ProviderError } from "./errors.ts";
import type {
  AudioRequest,
  AudioResult,
  GenerationProvider,
  ImageRequest,
  ImageResult,
  VisionRequest,
  VisionResult,
} from "./gateway/provider.ts";

// Keep the wire field order and omit absent options, including on CLI replays.
export function imageRequest({
  model,
  prompt,
  references,
  mask,
  size,
  seed,
  providerOptions,
  output,
  languageImage,
  parts,
}: ImageRequest): ImageRequest {
  return {
    model,
    prompt,
    references,
    ...(mask !== undefined && { mask }),
    ...(size !== undefined && { size }),
    ...(seed !== undefined && { seed }),
    ...(providerOptions !== undefined && { providerOptions }),
    ...(output !== undefined && { output }),
    ...(languageImage !== undefined && { languageImage }),
    ...(parts !== undefined && { parts }),
  };
}

export function audioRequest({
  model,
  prompt,
  sections,
  audioGuidance,
  durationS,
  seed,
  promptInfluence,
  providerOptions,
  inputAudio,
}: AudioRequest): AudioRequest {
  return {
    model,
    prompt,
    ...(audioGuidance !== undefined && { audioGuidance }),
    ...(sections && { sections }),
    ...(durationS !== undefined && { durationS }),
    ...(seed !== undefined && { seed }),
    ...(promptInfluence !== undefined && { promptInfluence }),
    ...(providerOptions !== undefined && { providerOptions }),
    ...(inputAudio?.length && { inputAudio }),
  };
}

export function visionRequest({
  model,
  prompt,
  images,
  providerOptions,
  json,
  responseSchema,
  sparseResponse,
  maxOutputTokens,
  reasoning,
}: VisionRequest): VisionRequest {
  return {
    model,
    prompt,
    images,
    ...(providerOptions !== undefined && { providerOptions }),
    ...(json && { json }),
    ...(responseSchema && { responseSchema }),
    ...(sparseResponse && { sparseResponse }),
    ...(maxOutputTokens !== undefined && { maxOutputTokens }),
    ...(reasoning !== undefined && { reasoning }),
  };
}

// Both the authoring Caller and the in-memory library arrive here after reservation.
// Keep the exact prepared request (including optional fields) for the adapter.
export function callMedia(
  provider: GenerationProvider,
  kind: "image",
  request: ImageRequest,
): Promise<ImageResult>;
export function callMedia(
  provider: GenerationProvider,
  kind: "audio",
  request: AudioRequest,
  operation: string,
): Promise<AudioResult>;
export function callMedia(
  provider: GenerationProvider,
  kind: "vision",
  request: VisionRequest,
): Promise<VisionResult>;
export function callMedia(
  provider: GenerationProvider,
  ...[kind, request, operation]:
    | ["image", ImageRequest]
    | ["audio", AudioRequest, string]
    | ["vision", VisionRequest]
) {
  switch (kind) {
    case "image":
      return provider.generateImage(request);
    case "vision":
      return provider.analyzeImages(request);
    case "audio":
      if (!provider.generateAudio)
        throw new ProviderError(`the provider cannot make audio (${operation})`);
      return provider.generateAudio(request);
  }
}
