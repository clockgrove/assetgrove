import { join } from "node:path";
import { ConfirmationError, type ApprovalGate } from "./approvals.ts";
import { BudgetExceededError } from "./budget.ts";
import type { RunContext } from "./commands/types.ts";
import { Caller } from "./calls.ts";
import { checkEnvironment, envUses } from "./env.ts";
import type { DecisionAnswer, ImageInput } from "./gateway/provider.ts";
import type { Script } from "./gateway/scripted.ts";
import { readRun, spendProfile, writeRun } from "./loop.ts";
import { holdsKey } from "./providers/adapter.ts";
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

export type ValidatorContext = Pick<RunContext, "env" | "workItem" | "extensions">;

export async function validatorDecision(
  runDir: string,
  image: ImageInput,
  question: string,
  script?: Script,
  gate?: ApprovalGate,
  context: ValidatorContext = {},
): Promise<{ question: string; answer: DecisionAnswer; call: CallRecord } | { refusal: string }> {
  try {
    const { extensions, env, workItem } = context;
    const settings = loadSettings({ inputs: [runDir], ...(env && { env }) });
    const uses = envUses(settings, holdsKey(settings, env, extensions?.adapters));
    checkEnvironment(settings.environment.allow, env, uses, settings.path);
    const provider = ProviderSet.fromSettings(settings, {
      ...(env && { env }),
      ...(extensions && {
        adapters: extensions.adapters,
        toolScope: {
          tools: extensions.tools,
          gate: { ...gate, settings },
          projectDir: process.cwd(),
        },
      }),
      operations: {
        ...(extensions?.operations ?? OPERATION_ROLES),
        [VALIDATOR_DECIDE_OPERATION]: "decisions",
      },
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
        SpendLedger.fromSettings(settings, {
          ...(env && { env }),
          ...(workItem !== undefined && { workItem }),
        }),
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
          runDir,
          ledger,
          capUsd: Math.min(run.capUsd, settings.caps.runUsd),
          priorSpentUsd: run.spentUsd,
        },
        { ...gate, settings },
        async (budget, index) => {
          const caller = new Caller({ provider, budget, routes: provider.routes, index });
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
        },
        async (spentUsd) => {
          if (spentUsd !== run.spentUsd) {
            run.spentUsd = spentUsd;
            await writeRun(runDir, run);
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
