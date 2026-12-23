import {
  ceilingUsd,
  localTranscript,
  paidTranscript,
  samples,
  speechModel,
} from "./audio/transcribe.ts";
import { lineComparator } from "./audio/words.ts";
import { Budget, resolveRunCap } from "./budget.ts";
import { checkEnvironment, envUses } from "./env.ts";
import { InputError } from "./errors.ts";
import { VercelGateway } from "./gateway/vercel.ts";
import { createProvider, holdsKey } from "./providers/adapter.ts";
import { loadSettings } from "./settings.ts";
import { assertNoOpenHold, ledgerFor, SpendLedger } from "./spend.ts";

export type SpeechCheck = {
  wav: Uint8Array;
  script: string;
  aliases?: Record<string, string>;
} & (
  | { route?: "local"; vocabulary: string[] }
  | { route: "gateway"; maxCostUsd: number; provider?: string }
);

export async function checkSpeech(input: SpeechCheck) {
  const compare = lineComparator(input.script, input.aliases);
  const pcm = await samples(input.wav);
  const free = {
    transcript: "",
    costUsd: 0,
    estimated: false,
    model: (input.route ?? "local") === "local" ? "soundswallower/en-us" : speechModel,
  };
  if (!pcm) return { ...free, ...compare("") };
  if (input.route === undefined || input.route === "local") {
    const transcript = await localTranscript(pcm, input.vocabulary);
    return { ...free, transcript, ...compare(transcript) };
  }
  if (input.route !== "gateway") throw new InputError("Unknown speech route");
  if (!Number.isFinite(input.maxCostUsd)) throw new InputError("Supply a speech check cap");
  const settings = loadSettings();
  const { usd } = resolveRunCap({ settings, flag: input.maxCostUsd });
  new Budget(usd).check(ceilingUsd, "speech check");
  const id = input.provider ?? "vercel-ai-gateway";
  const entry = settings.providers[id];
  if (!entry) throw new InputError("Configure the Vercel AI Gateway provider");
  checkEnvironment(
    settings.environment.allow,
    process.env,
    envUses(settings, holdsKey(settings)),
    settings.path,
  );
  assertNoOpenHold(settings);
  const { provider, keyPresent } = createProvider(id, entry);
  if (!(provider instanceof VercelGateway) || !keyPresent || !provider.billing.paid)
    throw new InputError("Speech checks require a configured paid Vercel AI Gateway key");
  const ledger = ledgerFor(SpendLedger.fromSettings(settings), provider);
  const result = await paidTranscript(pcm, provider, new Budget(usd, ledger));
  return { ...result, ...compare(result.transcript) };
}
