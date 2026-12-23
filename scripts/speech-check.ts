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
] as const;
const vocabulary = [...new Set(pairs.flat().join(" ").split(" "))];
const styles = {
  normal: ["-v", "en-us"],
  whisper: ["-v", "en-us+whisper"],
  shout: ["-v", "en-us+croak", "-a", "200", "-p", "80", "-s", "195", "-k", "20"],
};
const modulePath = process.env.ESPEAK_MODULE;
if (!modulePath) throw new Error("Supply the eSpeak module path");
const { default: speak } = await import(pathToFileURL(modulePath).href);
function paidRun() {
  const stateDir = process.env.PENDULUM_STATE_DIR;
  const relay = process.env.PENDULUM_GATEWAY_URL;
  if (!stateDir || !relay || !process.env.VERCEL_AI_GATEWAY_API_KEY)
    throw new Error("Supply a benchmark state directory, relay and key");
  const gateway = new VercelGateway({
    apiKey: process.env.VERCEL_AI_GATEWAY_API_KEY,
    baseURL: relay + "/v4/ai",
    quiet: true,
  });
  const budget = new Budget(
    0.12,
    SpendLedger.fromSettings({ stateDir, caps: { runUsd: 0.12, dailyUsd: 1, workItemUsd: 1 } }),
  );
  return { budget, gateway };
}
const paid = process.argv.includes("--paid") ? paidRun() : undefined;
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
      : await checkSpeech({ route: "local", wav, vocabulary, script: right });
    if (lineComparator(right)(result.transcript).status !== "pass") falseAlarm++;
    if (lineComparator(wrong)(result.transcript).status === "pass") falsePass++;
    console.log(style, right, result.transcript, result.costUsd, result.estimated);
  }
  console.log(style, { falsePass, falseAlarm });
}
console.log("USD", paid?.budget.spentUsd ?? 0);
