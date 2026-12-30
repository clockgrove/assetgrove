import { paidSpeechRun, localModel, localTranscript, paidComparison } from "./audio/transcribe.ts";
import {
  samples,
  speechModel,
  scriptData,
  speechCeiling,
  readComparison,
} from "./audio/speech-line.ts";
import { lineComparator } from "./audio/words.ts";
import { InputError } from "./errors.ts";
import { loadSettings } from "./settings.ts";

export type SpeechCheck = {
  wav: Uint8Array;
  script: string;
  aliases?: Record<string, string>;
} & (
  | { route?: "local"; modelsDir?: string }
  | { route: "gateway"; maxCostUsd: number; provider?: string }
);

export async function checkSpeech(input: SpeechCheck) {
  if (input.route === undefined || input.route === "local") {
    const compare = lineComparator(input.script, input.aliases);
    const pcm = await samples(input.wav);
    const transcript = pcm ? await localTranscript(pcm, input.modelsDir) : "";
    return {
      costUsd: 0,
      estimated: false,
      model: localModel,
      transcript,
      ...compare(transcript),
      reason: undefined,
    };
  }
  const data = scriptData(input.script);
  const pcm = await samples(input.wav);
  if (!pcm)
    return {
      ...readComparison(),
      model: speechModel,
      costUsd: 0,
      estimated: false,
      edits: undefined,
    };
  if (input.route !== "gateway") throw new InputError("Unknown speech route");
  if (!Number.isFinite(input.maxCostUsd)) throw new InputError("Supply a speech check cap");
  const { gateway, budget } = paidSpeechRun(
    loadSettings(),
    { flag: input.maxCostUsd },
    input.provider,
    speechCeiling(pcm.length, data),
  );
  return { ...(await paidComparison(pcm, data, gateway, budget)), edits: undefined };
}
