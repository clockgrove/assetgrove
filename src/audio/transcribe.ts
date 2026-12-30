import type { Transcriber } from "@clockgrove/groveconvert/media";
import { resolve } from "node:path";
import { Budget, resolveRunCap } from "../budget.ts";
import { checkEnvironment, envUses } from "../env.ts";
import { VercelGateway } from "../gateway/vercel.ts";
import { createProvider, holdsKey } from "../providers/adapter.ts";
import { routeName } from "../routes.ts";
import type { Settings } from "../settings.ts";
import { assertNoOpenHold, ledgerFor, SpendLedger } from "../spend.ts";
import { InputError } from "../errors.ts";
import { speechRequest, speechModel, speechCeiling, readComparison } from "./speech-line.ts";
export { samples } from "./speech-line.ts";

export const localModel = "parakeet-tdt-0.6b-v3";

async function loadRecognizer(modelsDir: string): Promise<Transcriber> {
  let grove;
  try {
    import.meta.resolve("sherpa-onnx-node");
    grove = await import("@clockgrove/groveconvert/media");
  } catch (cause) {
    throw new InputError(
      "For local speech checks install @clockgrove/groveconvert@^1.11.3 and sherpa-onnx-node@^2.0.4",
      { cause },
    );
  }
  return grove.loadTranscriber({ model: localModel, modelsDir });
}

// Share the large native model across successive lines, keeping only the latest directory.
let recognizer: { dir: string; ready: Promise<Transcriber> } | undefined;

export async function localTranscript(pcm: Float64Array, modelsDir = "models") {
  const dir = resolve(modelsDir);
  if (recognizer?.dir !== dir) recognizer = { dir, ready: loadRecognizer(dir) };
  const current = recognizer;
  try {
    const reader = await current.ready;
    // Give the voice detector quiet context so it does not clip words at the boundaries.
    const padding = 4800; // 300 ms at 16 kHz
    const samples = new Float32Array(pcm.length + 2 * padding);
    samples.set(pcm, padding);
    const result = await reader.transcribe({ samples, sampleRate: 16000 });
    return result.warnings.length
      ? ""
      : result.segments
          .map((s) => s.text)
          .join(" ")
          .trim();
  } catch (error) {
    if (recognizer === current) recognizer = undefined;
    throw error;
  }
}

export function paidSpeechRun(
  settings: Settings,
  cap: { flag: number } | { commandDefault: number },
  id = "vercel-ai-gateway",
  ceilingUsd?: number,
) {
  const { usd } = resolveRunCap({ settings, ...cap });
  if (ceilingUsd !== undefined) new Budget(usd).check(ceilingUsd, "speech check");
  const entry = settings.providers[id];
  if (!entry) throw new InputError("Configure the Vercel AI Gateway provider");
  checkEnvironment(
    settings.environment.allow,
    undefined,
    envUses(settings, holdsKey(settings)),
    settings.path,
  );
  assertNoOpenHold(settings);
  const { provider, keyPresent } = createProvider(id, entry);
  if (!(provider instanceof VercelGateway) || !keyPresent || !provider.billing.paid)
    throw new InputError("Speech checks require a configured paid Vercel AI Gateway key");
  const ledger = ledgerFor(SpendLedger.fromSettings(settings), provider);
  return { gateway: provider, budget: new Budget(usd, ledger) };
}

export async function paidComparison(
  pcm: Float64Array,
  data: string,
  gateway: VercelGateway,
  budget: Budget,
) {
  const ceilingUsd = speechCeiling(pcm.length, data);
  const provider = gateway.billing.providerId;
  const route = routeName(provider, "transcribe", speechModel);
  const ceiling = { provider, route, ceilingUsd };
  const reservation = budget.reserve(ceilingUsd, "speech check", route, { provider, ceilingUsd });
  let result;
  try {
    result = await gateway.analyzeImages(speechRequest(pcm, data));
  } catch (error) {
    budget.settle(reservation, ceilingUsd);
    throw error;
  }
  const reported = result.costUsd;
  const estimated = reported === undefined || reported < 0 || !Number.isFinite(reported);
  const costUsd = estimated ? ceilingUsd : reported;
  const requestId = result.requestIdSource === "local" ? undefined : result.requestId;
  budget.settle(reservation, costUsd, { ceiling, requestId });
  if (costUsd > ceilingUsd)
    throw new InputError("Speech check exceeded its reservation: $" + costUsd);
  return {
    model: speechModel,
    ...readComparison(result.text, result.finishReason),
    costUsd,
    estimated,
    requestId,
  };
}
