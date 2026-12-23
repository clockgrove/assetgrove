// Run with an external eSpeak NG installation. No generated audio is stored.
import { pathToFileURL } from "node:url";
import { samples, paidSpeechRun, paidTranscript } from "../src/audio/transcribe.ts";
import { lineComparator } from "../src/audio/words.ts";
import { loadSettings } from "../src/settings.ts";
import { checkSpeech } from "../src/speech-check.ts";

const short = [
  ["open the blue door", "close the blue door"],
  ["bring four red flags", "bring red flags"],
  ["take the high road", "take the high road now"],
  ["wait for me here", "wait for me there"],
] as const;
const longer = [
  [
    "the harvest festival starts at sunset, so bring your lantern",
    "the harvest festival starts at sunrise, so bring your lantern",
  ],
  ["I counted 27 sheep in the north field", "I counted 26 sheep in the north field"],
  [
    "Margaret left the key under the old stone bridge",
    "Margaret left the key under the stone bridge",
  ],
  [
    "do not trust the ferryman, he lies about the tide",
    "do trust the ferryman, he lies about the tide",
  ],
] as const;
const styles = {
  normal: ["-v", "en-us"],
  whisper: ["-v", "en-us+whisper"],
  shout: ["-v", "en-us+croak", "-a", "200", "-p", "80", "-s", "195", "-k", "20"],
};
export function paidRun(relay: string | undefined) {
  const settings = loadSettings();
  if (!relay || settings.providers["vercel-ai-gateway"]?.baseURL !== relay + "/v4/ai")
    throw new Error("Configure vercel-ai-gateway.baseURL for the Pendulum relay");
  return paidSpeechRun(settings, { commandDefault: 0.12 });
}

if (import.meta.main) {
  const modulePath = process.env.ESPEAK_MODULE;
  if (!modulePath) throw new Error("Supply the eSpeak module path");
  const { default: speak } = await import(pathToFileURL(modulePath).href);
  const paid = process.argv.includes("--paid")
    ? paidRun(process.env.PENDULUM_GATEWAY_URL)
    : undefined;
  // Keep paid runs to one set so the original twelve-call cap still holds.
  const modelsDir = process.argv
    .find((arg) => arg.startsWith("--models="))
    ?.slice("--models=".length);
  const sets = paid
    ? process.argv.includes("--longer")
      ? { longer }
      : { short }
    : { short, longer };
  for (const [set, pairs] of Object.entries(sets)) {
    let totalFalsePass = 0,
      totalFalseAlarm = 0;
    for (const [style, args] of Object.entries(styles)) {
      let falsePass = 0,
        falseAlarm = 0;
      for (const [right, wrong] of pairs) {
        const speech = await speak({
          arguments: ["-w", "line.wav", ...args, style === "shout" ? right.toUpperCase() : right],
        });
        const wav: Uint8Array = speech.FS.readFile("line.wav");
        const result = paid
          ? await paidTranscript((await samples(wav))!, paid.gateway, paid.budget)
          : await checkSpeech({ wav, script: right, modelsDir });
        if (lineComparator(right)(result.transcript).status !== "pass") falseAlarm++;
        if (lineComparator(wrong)(result.transcript).status === "pass") falsePass++;
        console.log(style, right, result.transcript, result.costUsd, result.estimated);
      }
      totalFalsePass += falsePass;
      totalFalseAlarm += falseAlarm;
      console.log(style, { falsePass, falseAlarm });
    }
    console.log(set, {
      clips: pairs.length * Object.keys(styles).length,
      totalFalsePass,
      totalFalseAlarm,
    });
  }
  console.log("USD", paid?.budget.spentUsd ?? 0);
}
