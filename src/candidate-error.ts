import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BudgetExceededError } from "./budget.ts";
import { EXIT, InputError, ProviderError } from "./errors.ts";
import { LicenseError } from "./license.ts";
import { redact } from "./redact.ts";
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
}

/** A later provider failure or refusal can follow a successful image call. */
export function crashedAfterImage(error: unknown, calls: CallRecord[]): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return (
    !(
      error instanceof ProviderError ||
      error instanceof BudgetExceededError ||
      error instanceof InputError ||
      error instanceof LicenseError ||
      (typeof code === "string" && Object.hasOwn(EXIT, code))
    ) &&
    calls.some((call) => call.output !== undefined && call.output.returned.outputFormat !== "none")
  );
}

export async function recordCrash(
  dir: string,
  candidate: number,
  step: string,
  error: unknown,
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
  return { candidate, step: redact(error instanceof CandidateStepError ? error.step : step), file };
}

export function crashMessage(crash: CandidateCrash): string {
  return `Assetgrove crashed during ${crash.step} (candidate ${crash.candidate}). The pictures are kept in the run. Repeat the same request to reuse them without paying for them again. See ${crash.file} in the run.`;
}
