import { useLimitLines } from "../use-limits.ts";
import { missingAnswer } from "../picture-check.ts";
import { crashRefusal } from "../candidate-error.ts";
import type { PlannedCall } from "../generators/generator.ts";
import type { ResolvedStyle } from "../style.ts";
import { dirname, join } from "node:path";
import { BudgetExceededError, capFromClause } from "../budget.ts";
import { EXIT, InputError, MissingInputsError, ProviderError } from "../errors.ts";
import type { ErrorCode } from "../errors.ts";
import { LicenseError } from "../license.ts";
import { LocalImageRefusedError } from "../local-use.ts";
import { LookDevStopError } from "../model3d/lookdev/stop.ts";
import { PROMPT_POLICY_OPERATION } from "../routes.ts";
import { redact } from "../redact.ts";
import { TemplateValueError } from "../template.ts";
import { candidateCredits } from "../loop.ts";
import { spendProfileOf } from "../runs/plan.ts";
import type { RunRecord, StagePlan } from "../loop.ts";
import { WORK_ITEM_ENV, SpendLimitError, limitLabel } from "../spend.ts";
import type { CreditSpend, SpendLedger, SpendStatus } from "../spend.ts";
import { estimateClause } from "../spend.ts";
import type { Failure, Outcome, WorkPlan } from "./types.ts";

/**
 * The one result document of a command: its fields, then the contract fields no field shadows.
 * The error message is redacted (src/redact.ts).
 */
export function resultDocument(command: string | null, outcome: Outcome): Record<string, unknown> {
  const { exitCode, fields, error } = outcome;
  return {
    ...fields,
    ok: exitCode === 0,
    exitCode,
    command: outcome.command ?? command,
    ...(error && { error: { ...error, message: redact(error.message) } }),
  };
}

/** A refusal: the error code's exit, the fields and summary so far, and the code and message. */
export function refusal(
  code: ErrorCode,
  message: string,
  fields: Record<string, unknown>,
  human: string,
): Outcome {
  return { exitCode: EXIT[code], fields, human, error: { code, message: redact(message) } };
}

/**
 * The error code of a thrown error: its own `code` when that is an error code of the exit table,
 * else one by its class; anything unrecognised is an internal error. The message is redacted.
 */
export function classify(error: unknown): Failure {
  const message = redact(error instanceof Error ? error.message : String(error));
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && Object.hasOwn(EXIT, code)) {
    const reason = (error as { reason?: unknown }).reason;
    const confirmation = (error as { confirmation?: Failure["confirmation"] }).confirmation;
    const problems = (error as { problems?: Failure["problems"] }).problems;
    const policy = (error as { policy?: unknown }).policy;
    const providerIds = (error as { providerIds?: unknown }).providerIds;
    return {
      code: code as ErrorCode,
      message,
      ...(code === "prompt_refused" &&
        policy !== null &&
        typeof policy === "object" && { policy: policy as Failure["policy"] }),
      ...(code === "format_unsupported" && typeof reason === "string" && { reason }),
      ...(confirmation !== undefined && { confirmation }),
      ...(code.startsWith("storage_") &&
        (error as { details?: object }).details !== undefined && {
          ...(error as { details: object }).details,
        }),
      ...(code === "handoff_check_failed" && Array.isArray(problems) && { problems }),
      ...(code === "route_unavailable" &&
        Array.isArray(providerIds) && { providerIds: providerIds as string[] }),
    };
  }
  if (error instanceof TemplateValueError) {
    const { template: name, field, optional } = error;
    return {
      code: "invalid_input",
      message,
      template: { name, field, ...(optional !== undefined && { optional }) },
    };
  }
  if (error instanceof LocalImageRefusedError)
    return { code: "invalid_input", message, localImages: error.localImages };
  if (error instanceof LookDevStopError)
    return { code: "invalid_input", message, lookdevStop: error.lookdevStop };
  if (error instanceof MissingInputsError)
    return {
      code: "invalid_input",
      message,
      missingInputs: error.missingInputs.map(({ field, fix, ...rest }) => ({
        field: redact(field),
        fix: redact(fix),
        ...rest,
      })),
    };
  if (error instanceof InputError) return { code: "invalid_input", message };
  if (typeof code === "string" && code.startsWith("ERR_PARSE_ARGS")) {
    return { code: "invalid_input", message };
  }
  if (error instanceof SpendLimitError) {
    const limit = {
      name: error.limit,
      ...(error.workItem !== undefined && { workItem: error.workItem }),
      ...(error.target !== undefined && { target: error.target }),
      limitUsd: error.limitUsd,
      spentUsd: error.spentUsd,
      requestedUsd: error.requestedUsd,
      ledger: error.ledger,
    };
    return {
      code: "cap_refused",
      message,
      limit,
      ...(error.project && { project: error.project }),
    };
  }
  if (error instanceof BudgetExceededError)
    return { code: "cap_refused", message, ...(error.project && { project: error.project }) };
  if (error instanceof ProviderError) return { code: "provider_error", message };
  if (error instanceof LicenseError)
    return {
      code: "license_refused",
      message,
      ...(error.terms !== undefined && {
        terms: error.terms.map(({ permission, answer, outcome }) => ({
          permission,
          answer,
          outcome,
        })),
      }),
    };
  return { code: "internal_error", message };
}

/** The outcome of a thrown error. */
export function failureOutcome(error: unknown): Outcome {
  const failure = classify(error);
  return { exitCode: EXIT[failure.code], fields: {}, human: "", error: failure };
}

export const usd = (n: number) => `$${n.toFixed(4)}`;

function formatSpend(spend: SpendStatus, counted: boolean): string[] {
  return [
    `spend ledger ${spend.ledger}` + (counted ? "" : " (free provider: not counted)"),
    ...spend.limits.map(
      (l) =>
        `  ${limitLabel(l)} (${l.source}): ${usd(l.spentUsd)} spent${estimateClause(l.credits)}, ${usd(l.remainingUsd)} left`,
    ),
    ...(spend.workItem === null
      ? [`  no work item named (--work-item or ${WORK_ITEM_ENV}); the daily limit applies`]
      : []),
  ];
}

/**
 * The outcome of a dry run: the WorkPlan's fields (design section 6), the command's own plan
 * detail as `plan` when it has one, the spend left under each ledger limit, and a refusal (exit 3)
 * when the forecast is over the run's cap or, for a paid request, over what is left under a limit.
 * An unpaid request's calls are not counted (`spend.counted` false), so the limits never refuse it.
 */
export async function dryRunOutcome(
  work: WorkPlan,
  human: string,
  ledger: SpendLedger,
  detail?: Record<string, unknown>,
  color?: ResolvedStyle["color"],
): Promise<Outcome> {
  const palette = color?.palette;
  const paletteOnly = color?.rule === "palette";
  const counted = work.paid;
  const spend = { ...ledger.forProfile(await spendProfileOf(work)).status(), counted };
  const over = counted
    ? spend.limits.find((l) => work.forecastUsd > l.remainingUsd + 1e-9)
    : undefined;
  const fields = {
    dryRun: true,
    ...(palette?.length && { palette, paletteOnly }),
    ...(detail && {
      plan: {
        ...detail,
        estimateUsd: work.forecastUsd,
        capUsd: work.capUsd,
        withinCap: withinCap(work),
      },
    }),
    ...work,
    spend,
    withinLimits: over === undefined,
  };
  const hits = work.promptPolicy?.hits ?? [];
  const text = [
    human,
    ...useLimitLines(work.jobs),
    ...(palette?.length
      ? [
          paletteOnly
            ? `The picture will use only these palette colours, even if the description names another: ${palette.join(", ")}.`
            : `Full colour allows other colours. Palette guidance: ${palette.join(", ")}.`,
        ]
      : []),
    // The plan step calls no model: a hit it did not refuse is decided when the run starts.
    ...(hits.length > 0
      ? [
          `prompt policy: ${hits.map((h) => `"${h.term}" (${h.ambiguous ? `${h.kind}, also an ordinary word` : h.kind}) in ${h.part}`).join(", ")}: decided by the model check when the run starts`,
        ]
      : []),
    `request ${work.digest}`,
    // A dry run creates nothing: the line names where the run would go.
    `run directory (not created) ${work.runDir}`,
    ...formatSpend(spend, counted),
  ].join("\n");
  if (!withinCap(work))
    return refusal(
      "cap_refused",
      `forecast ${usd(work.forecastUsd)} exceeds the $${work.capUsd.toFixed(2)} cap${capFrom(work)}`,
      fields,
      text,
    );
  if (over)
    return refusal(
      "cap_refused",
      `forecast ${usd(work.forecastUsd)} exceeds the ${usd(over.remainingUsd)} left under the ${limitLabel(over)}`,
      fields,
      text,
    );
  return { exitCode: 0, fields, human: text };
}

/** Where a WorkPlan's cap came from, as a clause for the cap line; empty when unknown. */
function capFrom(work: WorkPlan): string {
  return capFromClause(work.capSource);
}

/** The plan's style references as dry-run lines: how many are sent and which routes take none. */
export function formatStyleReferences(work: WorkPlan): string[] {
  const refs = work.styleReferences;
  if (refs === undefined) return [];
  return [
    `style references: ${refs.references.length} of ${refs.matched} (${refs.ranking})`,
    ...refs.unsupported.map((u) => `  ${u.operation}  ${u.model}  takes no style references`),
  ];
}

function withinCap(work: WorkPlan): boolean {
  return work.forecastUsd <= work.capUsd + 1e-9;
}

/** Policy runs once for the request, outside the command's own call planner. */
export function withPolicyCalls(work: WorkPlan, calls: readonly PlannedCall[]): PlannedCall[] {
  const all = [...calls];
  for (const { operation, model, estimatedCostUsd, count } of work.jobs) {
    if (operation !== PROMPT_POLICY_OPERATION) continue;
    for (let i = 0; i < count; i++) all.push({ operation, model, estimatedCostUsd });
  }
  return all;
}

export function formatCalls(work: WorkPlan, calls: readonly PlannedCall[]): string[] {
  return [
    ...calls.map(
      (c) =>
        `  ${c.operation}${c.purpose ? " " + c.purpose : ""}  ${c.model}${c.thinkingLevel ? ` (thinking ${c.thinkingLevel})` : ""}  ~${usd(c.estimatedCostUsd)}`,
    ),
    formatForecast(work),
  ];
}

function formatForecast(work: WorkPlan): string {
  return (
    `forecast ${usd(work.forecastUsd)} against a $${work.capUsd.toFixed(2)} cap${capFrom(work)}` +
    (withinCap(work) ? "" : " (over the cap)")
  );
}

/** A WorkPlan's jobs as dry-run text, for a command with no plan text of its own. */
export function formatWork(command: string, work: WorkPlan): string {
  const calls = work.jobs.reduce((n, j) => n + j.count, 0);
  return [
    `dry run: ${command}, ${calls} planned call(s), nothing spent`,
    ...work.jobs.map(
      (j) =>
        `  ${j.operation}${j.purpose ? " " + j.purpose : ""}  ${j.model}  ${j.count} x ~${usd(j.estimatedCostUsd)}`,
    ),
    formatForecast(work),
    ...formatStyleReferences(work),
  ].join("\n");
}

/** A stage plan as dry-run text. */
export function formatPlan(plan: StagePlan, work: WorkPlan): string {
  const calls = work.jobs.reduce((n, job) => n + job.count, 0);
  const policy = work.jobs.filter((job) => job.operation === PROMPT_POLICY_OPERATION);
  const perRequest = plan.perRequest.length + policy.reduce((n, job) => n + job.count, 0);
  const lines = [
    `dry run: ${plan.requested} ${plan.kind} candidate(s), ${calls} planned call(s), nothing spent`,
  ];
  for (const c of plan.perCandidate) {
    lines.push(`  ${c.operation}  ${c.model}  ~${usd(c.estimatedCostUsd)} per call`);
  }
  for (const c of plan.perRequest) {
    lines.push(`  ${c.operation}  ${c.model}  ~${usd(c.estimatedCostUsd)} once per request`);
  }
  for (const job of policy) {
    lines.push(
      `  ${job.operation}  ${job.model}  ${job.count} x ~${usd(job.estimatedCostUsd)} per request`,
    );
  }
  if (plan.budget) {
    const { limits, tier, tierClass } = plan.budget;
    const of = [
      ...(tier !== undefined ? [`tier ${tier}`] : []),
      ...(tierClass !== undefined ? [`class ${tierClass}`] : []),
    ];
    lines.push(
      `budget: ${Object.entries(limits)
        .map(([k, v]) => `${k} ${v}`)
        .join(", ")}` + (of.length > 0 ? ` (${of.join(", ")})` : ""),
    );
  }
  for (const c of plan.clips ?? []) {
    // Said before the spend: which requested families the run may not deliver, and at what cost.
    const said = {
      direct: `delivered (${c.by}${c.clip !== undefined ? ` ${c.clip}` : ""})`,
      map: `may be missing: a clip-map decision maps it or lists it in missingClips (~${usd(c.ifMissingUsd ?? 0)} charged if missing)`,
      cannot: "will be missing: listed in missingClips, nothing charged for it",
    }[c.delivery];
    lines.push(`clip ${c.family}: ${said}; ~${usd(c.forecastUsd)} of the forecast`);
  }
  if (plan.perCandidate.some((c) => c.purpose === "relight"))
    lines.push("Includes a lighting edit and review plus one possible retry per passing scene.");
  if (plan.composition) {
    lines.push(`composition reference: ${plan.composition.image}`);
    for (const l of plan.composition.landmarks)
      lines.push(`  landmark ${l.name} at (${l.x}, ${l.y}), tolerance ${l.tolerance} px`);
  }
  if (plan.fullFrame)
    lines.push(
      `full frame: asked opaque, delivered whole with no background removal (${plan.fullFrame.reason})`,
    );
  lines.push(
    `per candidate: ${plan.perCandidate.length} call(s)` +
      (perRequest > 0 ? `; per request: ${perRequest} call(s)` : ""),
    formatForecast(work),
  );
  return lines.join("\n");
}

/** A returned run can still offer a pick even when a later call hit a limit. */
export function runOutcome(
  run: RunRecord,
  fields: Record<string, unknown>,
  human: string,
): Outcome {
  if (run.candidates.length > 0) return { exitCode: 0, fields, human };
  if (run.stopped) return refusal("cap_refused", run.stopped, fields, human);
  if (run.crashes?.length === run.requested && run.crashes[0])
    return refusal("candidate_error", crashRefusal(run.crashes[0]), fields, human);
  const missing = missingAnswer(run);
  if (missing !== undefined) return refusal("provider_error", missing, fields, human);
  if (run.errors.length > 0 && run.errors.length === run.filtered) {
    return refusal(
      "provider_error",
      `every candidate failed to generate: ${run.errors[0]}`,
      fields,
      human,
    );
  }
  return refusal(
    "qa_found_nothing",
    `no candidate passed QA (${filteredBy(run.rejections ?? [])})`,
    fields,
    human,
  );
}

/**
 * How many candidates QA filtered and by which checks, each with the number of candidates it
 * filtered, most first: "4 filtered: edge-halo 4, palette 1".
 */
function filteredBy(rejections: NonNullable<RunRecord["rejections"]>): string {
  const counts = new Map<string, number>();
  for (const rejection of rejections) {
    const checks = new Set(
      rejection.reasons.filter((r) => !r.passed && !r.shadow).map((r) => r.check),
    );
    for (const check of checks) counts.set(check, (counts.get(check) ?? 0) + 1);
  }
  const named = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "en"));
  return (
    `${rejections.length} filtered` +
    (named.length > 0 ? `: ${named.map(([c, n]) => `${c} ${n}`).join(", ")}` : "")
  );
}

/** Filtered candidates and their reasons, shared by stage and request-change. */
export function formatRejections(run: RunRecord, runDir: string): string[] {
  const undeclared = new Set(
    (run.filtering ?? []).filter((s) => s.cause === "undeclared").map((s) => s.check),
  );
  const lines: string[] = [];
  for (const rejection of run.rejections ?? []) {
    for (const r of rejection.reasons.filter((reason) => !reason.passed && !reason.shadow))
      lines.push(
        `candidate ${rejection.candidate} filtered: ${r.check}${r.notMade ? " not made" : ""}: ${r.reason}`,
      );
    for (const r of rejection.reasons.filter((reason) => !reason.passed && reason.shadow))
      lines.push(
        `candidate ${rejection.candidate} also failed, not filtered${undeclared.has(r.check) ? " (undeclared check)" : ""}: ${r.check}: ${r.reason}`,
      );
    if (rejection.costUsd !== undefined)
      lines.push(`candidate ${rejection.candidate} cost ${costText(rejection.costUsd, rejection)}`);
    if (rejection.file !== undefined)
      lines.push(`candidate ${rejection.candidate} kept: ${join(runDir, rejection.file)}`);
    if (rejection.artifacts?.length)
      lines.push(
        `candidate ${rejection.candidate} renders: ${join(runDir, dirname(rejection.artifacts[0]!))}`,
      );
  }
  return lines;
}

/** The credits text, saying when some calls reported no count and so the total is incomplete. */
function creditCount(credits: number, uncounted: number | undefined): string {
  if (uncounted === undefined || uncounted === 0) return `${credits} credits`;
  const calls = `${uncounted} call${uncounted === 1 ? "" : "s"}`;
  return credits === 0
    ? `credits unavailable (${calls} reported no credit count)`
    : `${credits} credits, plus ${calls} that reported no credit count`;
}

/**
 * A provider's credits with the dollar figure of the same calls: priced at the set usdPerCredit,
 * or an estimate from list prices. Each `CreditSpend` has one basis, so the figure has one too.
 */
export function creditLine(c: CreditSpend): string {
  const count = creditCount(c.credits, c.uncounted);
  return c.estimated
    ? `${c.provider}: ${count}; ${usd(c.usd)} is an estimate from list prices, not a charge`
    : `${c.provider}: ${count} (${usd(c.usd)} at the set usdPerCredit)`;
}

/** `estimateClause` set off before the words that follow a run's total. */
function spentClause(credits: readonly CreditSpend[] | undefined): string {
  const clause = estimateClause(credits);
  return clause === "" ? "" : `${clause},`;
}

/** A call's or candidate's dollars, with its credits and its estimate mark when it is metered. */
export function costText(
  costUsd: number | null,
  c: { credits?: number; costEstimated?: boolean; creditsUncounted?: number },
): string {
  if (costUsd === null) return "covered by plan";
  if (c.credits === undefined) return usd(costUsd);
  return `${creditCount(c.credits, c.creditsUncounted)}, ${usd(costUsd)}${c.costEstimated ? " estimate from list prices" : ""}`;
}

/** A staged run as text: its candidates with their reasons, rejections and identity agreement. */
export function formatRun(run: RunRecord, runDir: string): string {
  const covered =
    run.spentUsd === 0 &&
    (run.candidates.some((c) => c.provenance.costUsd === null) ||
      run.rejections?.some((r) => r.costUsd === null));
  const lines = [
    `run ${run.runId}: ${run.candidates.length} of ${run.requested} candidates passed QA` +
      (covered
        ? " (covered by plan)"
        : ` ($${run.spentUsd.toFixed(4)} spent${spentClause(run.credits)} of a $${run.capUsd.toFixed(2)} cap${capFromClause(run.capSource)})`),
    `staged in ${runDir}`,
    ...(run.credits ?? []).map(creditLine),
  ];
  if (run.stopped) lines.push(`stopped early: ${run.stopped}`);
  // A check neither its kind nor core declares is recorded, never filters, and is named here.
  const undeclared = new Set(
    (run.filtering ?? []).filter((s) => s.cause === "undeclared").map((s) => s.check),
  );
  for (const check of undeclared)
    lines.push(
      `check ${check} is declared by neither its kind nor core: its reasons are shown, never filter`,
    );
  for (const c of run.candidates) {
    lines.push(
      "",
      `${c.id}  ${join(runDir, c.file)}  (${c.mediaType}, ${costText(c.provenance.costUsd, candidateCredits(c.provenance.calls))})`,
    );
    for (const r of c.reasons) {
      // A shadow check is recorded beside QA: its verdict is shown, but it filtered nothing.
      const tag = r.shadow
        ? `${r.source}; ${r.passed ? "passed" : "failed"}, not filtered${undeclared.has(r.check) ? " (undeclared check)" : ""}`
        : r.source;
      lines.push(`    ${r.check} [${tag}]: ${r.reason}`);
    }
    const review = c.artifacts?.find((path) => path.endsWith("/review.html"));
    if (review) lines.push(`    review: ${join(runDir, review)}`);
    if (c.artifacts?.length) lines.push(`    renders: ${join(runDir, dirname(c.artifacts[0]!))}`);
  }
  lines.push(...formatRejections(run, runDir));
  if (run.identity) {
    const a = run.identity.agreement;
    lines.push(
      `identity ${run.identity.mode} against "${run.identity.subject}" lock ${run.identity.lockVersion}` +
        ` (threshold ${run.identity.threshold}): ${run.identity.scores} scored,` +
        ` agrees with QA on ${a.agree} of ${a.scored} (${(a.rate * 100).toFixed(0)}%),` +
        ` identity-only failures ${a.identityOnlyFailed}, QA-only failures ${a.qaOnlyFailed}`,
    );
  }
  if (run.candidates.length > 0) {
    lines.push(
      "",
      `pick one with: assetgrove pick --run ${runDir} --candidate <id> --target <dir>`,
    );
  }
  return lines.join("\n");
}
