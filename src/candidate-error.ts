import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BudgetExceededError } from "./budget.ts";
import { CandidateOutputError, EXIT, InputError, ProviderError } from "./errors.ts";
import { LicenseError } from "./license.ts";
import { redact } from "./redact.ts";
import { AUDIO_OPERATION } from "./routes.ts";
import type { CallRecord } from "./types.ts";

/** Carry the failing step across a generator boundary without putting the cause in the answer. */
export class CandidateStepError extends Error {
  readonly step: string;
  constructor(step: string, message: string, cause: unknown) {
    super(message, { cause });
    this.step = step;
  }
}

export interface CandidateCrash {
  candidate: number;
  step: string;
  file: string;
  saved?: "pictures" | "audio";
}

/** A provider failure or refusal can follow successful calls of any kind. */
export function isCandidateCrash(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return !(
    error instanceof ProviderError ||
    error instanceof BudgetExceededError ||
    error instanceof InputError ||
    error instanceof CandidateOutputError ||
    error instanceof LicenseError ||
    (typeof code === "string" && Object.hasOwn(EXIT, code))
  );
}

export async function recordCrash(
  dir: string,
  candidate: number,
  step: string,
  error: unknown,
  calls: CallRecord[],
): Promise<CandidateCrash> {
  const file = `candidate-${candidate}.stack.txt`;
  const frames: string[] = [];
  const seen = new Set<unknown>();
  for (let cause = error; cause !== undefined && !seen.has(cause); ) {
    seen.add(cause);
    frames.push(cause instanceof Error ? (cause.stack ?? cause.message) : String(cause));
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  await writeFile(join(dir, file), redact(frames.join("\nCaused by: ") + "\n"));
  const crash: CandidateCrash = {
    candidate,
    step: redact(error instanceof CandidateStepError ? error.step : step),
    file,
  };
  if (calls.some((c) => c.output && c.output.returned.outputFormat !== "none"))
    crash.saved = "pictures";
  else if (calls.some((c) => c.operation === AUDIO_OPERATION || c.operation === "speech"))
    crash.saved = "audio";
  return crash;
}

export function crashMessage(crash: CandidateCrash): string {
  const kept = crash.saved ? ` The run keeps the ${crash.saved}.` : "";
  return `Assetgrove crashed during ${crash.step} (candidate ${crash.candidate}).${kept} See ${crash.file} in the run.`;
}

/** Only a failed run resumes. A successful run returns its cached result. */
export function crashRefusal(crash: CandidateCrash): string {
  return (
    crashMessage(crash) +
    (crash.saved
      ? ` Repeat the same request to reuse the ${crash.saved} without paying again.`
      : "")
  );
}
