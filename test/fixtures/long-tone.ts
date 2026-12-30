import { fileURLToPath } from "node:url";
// Keep the actual provider duration boundaries without mastering millions
// of samples when only timing, billing or provenance matters.
import type { Script } from "../../src/gateway/scripted.ts";
import tone from "./audio-script.ts";
import { toneWav } from "./wav.ts";

export const LONG_TONE = fileURLToPath(import.meta.url);
export const sampleRate = 4000;
export default {
  ...tone,
  audio(request) {
    const length = Math.round((request.durationS ?? 1) * sampleRate);
    return {
      audio: { mediaType: "audio/wav", bytes: toneWav({ sampleRate, channels: 2, length }) },
      costUsd: 0.08,
    };
  },
} satisfies Script;
