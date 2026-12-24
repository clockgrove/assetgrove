import { paidSpeechRun, localModel, localTranscript, paidTranscript } from "./audio/transcribe.ts";
import { samples, speechModel } from "./audio/speech-line.ts";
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
  const compare = lineComparator(input.script, input.aliases);
  const pcm = await samples(input.wav);
  const free = {
    transcript: "",
    costUsd: 0,
    estimated: false,
    model: (input.route ?? "local") === "local" ? localModel : speechModel,
  };
  if (!pcm) return { ...free, ...compare("") };
  if (input.route === undefined || input.route === "local") {
    const transcript = await localTranscript(pcm, input.modelsDir);
    return { ...free, transcript, ...compare(transcript) };
  }
  if (input.route !== "gateway") throw new InputError("Unknown speech route");
  if (!Number.isFinite(input.maxCostUsd)) throw new InputError("Supply a speech check cap");
  const { gateway, budget } = paidSpeechRun(
    loadSettings(),
    { flag: input.maxCostUsd },
    input.provider,
    pcm.length,
  );
  const result = await paidTranscript(pcm, gateway, budget);
  return { ...result, ...compare(result.transcript) };
}
