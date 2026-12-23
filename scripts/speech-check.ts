// Run with an external eSpeak NG installation. No generated audio is stored.
import { pathToFileURL } from "node:url";
import { samples, paidTranscript } from "../src/audio/transcribe.ts";
import { lineComparator } from "../src/audio/words.ts";
import { Budget } from "../src/budget.ts";
import { VercelGateway } from "../src/gateway/vercel.ts";
import { checkSpeech } from "../src/speech-check.ts";
import { SpendLedger } from "../src/spend.ts";

const pairs = [
  ["open the blue door", "close the blue door"],
  ["bring four red flags", "bring red flags"],
  ["take the high road", "take the high road now"],
  ["wait for me here", "wait for me there"],
];
const vocabulary = [...new Set(pairs.flat().join(" ").split(" "))];
const styles = {
  normal: ["-v", "en-us"],
  whisper: ["-v", "en-us+whisper"],
  shout: ["-v", "en-us+croak", "-a", "200", "-p", "80", "-s", "195", "-k", "20"],
};
const stateDir = process.env.PENDULUM_STATE_DIR;
const modulePath = process.env.ESPEAK_MODULE;
const relay = process.env.PENDULUM_GATEWAY_URL;
if (!stateDir || !modulePath || !relay || !process.env.VERCEL_AI_GATEWAY_API_KEY)
  throw new Error("Supply a benchmark state directory, eSpeak module, relay and key");
const { default: speak } = await import(pathToFileURL(modulePath).href);
const gateway = new VercelGateway({
  apiKey: process.env.VERCEL_AI_GATEWAY_API_KEY,
  baseURL: relay + "/v4/ai",
  quiet: true,
});
const budget = new Budget(
  0.12,
  SpendLedger.fromSettings({ stateDir, caps: { runUsd: 0.12, dailyUsd: 1, workItemUsd: 1 } }),
);
for (const [style, args] of Object.entries(styles)) {
  const scores = {
    local: { falsePass: 0, falseAlarm: 0 },
    gateway: { falsePass: 0, falseAlarm: 0 },
  };
  for (const [right, wrong] of pairs) {
    const speech = await speak({
      arguments: ["-w", "line.wav", ...args, style === "shout" ? right!.toUpperCase() : right],
    });
    const wav: Uint8Array = speech.FS.readFile("line.wav");
    const local = await checkSpeech({ route: "local", wav, vocabulary, script: right! });
    const paid = await paidTranscript((await samples(wav))!, gateway, budget);
    for (const [route, result] of [
      ["local", local],
      ["gateway", paid],
    ] as const) {
      const score = scores[route];
      if (lineComparator(right!)(result.transcript).status !== "pass") score.falseAlarm++;
      if (lineComparator(wrong!)(result.transcript).status === "pass") score.falsePass++;
      console.log(style, route, right, result.transcript, result.costUsd, result.estimated);
    }
  }
  console.log(style, JSON.stringify(scores));
}
console.log("USD", budget.spentUsd);
