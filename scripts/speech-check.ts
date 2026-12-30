// Run with an external eSpeak NG installation. No generated audio is stored.
import { pathToFileURL } from "node:url";
import { samples, paidSpeechRun, paidComparison } from "../src/audio/transcribe.ts";
import { scriptData } from "../src/audio/speech-line.ts";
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

  const modelsDir = process.argv
    .find((arg) => arg.startsWith("--models="))
    ?.slice("--models=".length);
  const sets = paid
    ? process.argv.includes("--longer")
      ? {
          longer: [
            [
              "Hesper Vale counted seven fires beyond the river",
              "Hesper Vale counted six fires beyond the river",
            ],
            [
              "Do not follow Veyra beyond the stone bridge",
              "Do follow Veyra beyond the stone bridge",
            ],
            ["Call Orven Dask before the last bell rings", "Call Orven before the last bell rings"],
          ] as const,
        }
      : {
          short: [
            ["Come here Hesper", "Come here Hester"],
            ["Wait for Zayr", "Wait for for Zayr"],
            ["Veyra left", "Veyra just left"],
          ] as const,
        }
    : { short, longer };
  const voices = paid ? { normal: styles.normal } : styles;
  for (const [set, pairs] of Object.entries(sets)) {
    let totalFalsePass = 0,
      totalFalseAlarm = 0;
    for (const [style, args] of Object.entries(voices)) {
      let falsePass = 0,
        falseAlarm = 0;
      for (const [right, wrong] of pairs) {
        const speech = await speak({
          arguments: ["-w", "line.wav", ...args, style === "shout" ? right.toUpperCase() : right],
        });
        const wav: Uint8Array = speech.FS.readFile("line.wav");
        if (paid) {
          const pcm = await samples(wav);
          if (!pcm) throw new Error("No audible benchmark clip");
          for (const script of [right, wrong]) {
            const result = await paidComparison(pcm, scriptData(script), paid.gateway, paid.budget);
            if (script === right && result.status !== "pass") falseAlarm++;
            if (script === wrong && result.status === "pass") falsePass++;
            console.log(style, right, script, result);
          }
        } else {
          const result = await checkSpeech({ wav, script: right, modelsDir });
          if (result.status !== "pass") falseAlarm++;
          if (lineComparator(wrong)(result.transcript).status === "pass") falsePass++;
          console.log(style, right, result.transcript, result.costUsd, result.estimated);
        }
      }
      totalFalsePass += falsePass;
      totalFalseAlarm += falseAlarm;
      console.log(style, { falsePass, falseAlarm });
    }
    console.log(set, {
      clips: pairs.length * Object.keys(voices).length,
      totalFalsePass,
      totalFalseAlarm,
    });
  }
  console.log("USD", paid?.budget.spentUsd ?? 0);
}
