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
