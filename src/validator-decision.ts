import { join } from "node:path";
import { ConfirmationError, type ApprovalGate } from "./approvals.ts";
import { Budget, BudgetExceededError } from "./budget.ts";
import { Caller } from "./calls.ts";
import { checkEnvironment } from "./env.ts";
import type { DecisionAnswer, ImageInput } from "./gateway/provider.ts";
import type { Script } from "./gateway/scripted.ts";
import { readRun, spendProfile, writeRun } from "./loop.ts";
import { ProviderSet } from "./providers/set.ts";
import { sha256 } from "./request.ts";
import { OPERATION_ROLES, RouteAmbiguousError, RouteUnavailableError } from "./routes.ts";
import { withValidatorSpend } from "./runs/execute.ts";
import { LOCK_FILE, waitForLock } from "./runs/lock.ts";
import { jobOf, paidBy } from "./runs/plan.ts";
import { loadSettings } from "./settings.ts";
import { assertNoOpenHold, ledgerFor, SpendLedger } from "./spend.ts";
import type { CallRecord } from "./types.ts";

export const VALIDATOR_DECIDE_OPERATION = "validator-decide";

export async function validatorDecision(
  runDir: string,
  image: ImageInput,
  question: string,
  script?: Script,
  gate?: ApprovalGate,
): Promise<{ question: string; answer: DecisionAnswer; call: CallRecord } | { refusal: string }> {
  try {
    const settings = loadSettings({ inputs: [runDir] });
    checkEnvironment(settings.environment.allow);
    const provider = ProviderSet.fromSettings(settings, {
      operations: { ...OPERATION_ROLES, [VALIDATOR_DECIDE_OPERATION]: "decisions" },
      ...(script && { script }),
    });
    const route = provider.routes[VALIDATOR_DECIDE_OPERATION];
    if (!route || !provider.callable(route) || !provider.declares(route, "decide"))
      return { refusal: "no_provider" };

    // Different picks of the same run can write to different targets under different library locks.
    const lock = await waitForLock(join(runDir, LOCK_FILE));
    try {
      const run = await readRun(runDir);
      if (!Number.isFinite(run.spentUsd) || run.spentUsd < 0 || !Number.isFinite(run.capUsd))
        return { refusal: "unavailable" };
      const job = jobOf(VALIDATOR_DECIDE_OPERATION, route);
      const paid = paidBy(provider, [job]);
      if (paid) assertNoOpenHold(settings);
      const ledger = ledgerFor(
        SpendLedger.fromSettings(settings),
        provider,
        await spendProfile(run),
      );
      const reference = {
        ...image,
        role: "candidate",
        path: "candidate",
        sha256: sha256(image.bytes),
      };
      return await withValidatorSpend(
        {
          job,
          paid,
          runId: run.runId,
          image: reference.sha256,
          question: sha256(Buffer.from(question)),
          capUsd: run.capUsd,
          priorSpentUsd: run.spentUsd,
        },
        { ...gate, settings },
        async () => {
          const budget = new Budget(run.capUsd, ledger);
          const caller = new Caller({ provider, budget, routes: provider.routes });
          try {
            const { result, record } = await caller.decide(
              VALIDATOR_DECIDE_OPERATION,
              question,
              [reference],
              {
                type: "boolean",
                instructions: question,
              },
            );
            return { question, answer: result.answer, call: record };
          } finally {
            // A provider failure can still settle a reservation at its estimate.
            if (budget.spentUsd !== run.spentUsd) {
              run.spentUsd = budget.spentUsd;
              await writeRun(runDir, run);
            }
          }
        },
      );
    } finally {
      lock.release();
    }
  } catch (error) {
    if (error instanceof BudgetExceededError) return { refusal: "cap_reached" };
    if (error instanceof ConfirmationError) return { refusal: "confirmation_required" };
    if (error instanceof RouteUnavailableError || error instanceof RouteAmbiguousError)
      return { refusal: "no_provider" };
    return { refusal: "provider_error" };
  }
}
