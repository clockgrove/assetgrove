import type { Script } from "../../src/gateway/scripted.ts";
import type { SpeechRequest } from "../../src/gateway/provider.ts";
import { toneWav } from "./wav.ts";

export default {
  paid: true,
  image() {
    throw new Error("unexpected image");
  },
  vision() {
    throw new Error("unexpected vision");
  },
  audio(request: SpeechRequest) {
    const length = request.prompt === "Go!" ? 13230 : request.voice.id === "nova" ? 44100 : 66150;
    return {
      audio: { mediaType: "audio/wav", bytes: toneWav({ length }) },
      costUsd: (Buffer.byteLength(request.prompt) * 15) / 1e6,
    };
  },
} satisfies Script;
