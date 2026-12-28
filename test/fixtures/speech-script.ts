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
    if (request.prompt === "Timed") {
      return {
        audio: { mediaType: "audio/wav", bytes: toneWav({ sampleRate: 24000, length: 12120 }) },
        speechMarks: {
          unit: "word" as const,
          segments: [{ words: request.prompt, start: 0, end: 0.505 }],
        },
        costUsd: 0.001,
      };
    }
    const length = request.prompt === "Go!" ? 13230 : request.voice.id === "thalia" ? 44100 : 66150;
    return {
      audio: { mediaType: "audio/wav", bytes: toneWav({ length }) },
      costUsd: (Buffer.byteLength(request.prompt) * 15) / 1e6,
    };
  },
} satisfies Script;
