/**
 * What a staged run paid for that no staged candidate can use: the candidates QA
 * rejected, and the calls made for clip families that came back missing. It is totalled from the
 * run record alone, so it reads no ledger and changes nothing that is reserved, recorded or
 * confirmed.
 */
import type { RunRecord } from "../loop.ts";
import type { Provenance } from "../types.ts";

/** A rejected candidate and what it cost. */
export interface RejectedSpend {
  /** The candidate id, `c<n>`. */
  id: string;
  costUsd: number | null;
  /** The checks that filtered it. */
  failedChecks: string[];
  /** Where the result and `run.json` hold the cost. */
  costField: string;
}

/** A clip family that came back missing and what the run paid toward it. */
export interface MissingClipSpend {
  family: string;
  /** The cost of the call made for it, counted once for the run; 0 when no call was made. */
  costUsd: number;
  /** The call, when one was made: the `clip-map` decision that left the family missing. */
  operation?: string;
  model?: string;
  requestId?: string;
  /** The candidate whose calls and cost hold it; absent when that candidate is in `errors`. */
  paidBy?: string;
  /** Whether `paidBy` was rejected, so `rejectedCandidatesUsd` already counts it. */
  inRejectedCandidate: boolean;
  /** Every candidate, staged or rejected, that lists the family in `missingClips`. */
  candidates: string[];
}

export interface UnusableSpend {
  /**
   * `rejectedCandidatesUsd` plus `missingClipsUsd`, each call counted once: a missing family's
   * call that a rejected candidate made is in that candidate's cost already.
   */
  usd: number;
  rejectedCandidatesUsd: number;
  missingClipsUsd: number;
  rejectedCandidates: RejectedSpend[];
  missingClips: MissingClipSpend[];
  /** What the staged candidates cost, their missing families' calls included. */
  stagedCandidatesUsd: number;
  /**
   * `spentUsd` less the staged and rejected candidates' costs: the run's own prompt-policy check,
   * and what candidates listed in `errors` and failed calls were charged. Not part of `usd`.
   */
  outsideCandidatesUsd: number;
  /** The run's `spentUsd`: `stagedCandidatesUsd + rejectedCandidatesUsd + outsideCandidatesUsd`. */
  spentUsd: number;
}

/** A sum of costs without binary-fraction noise (0.1 + 0.2), kept to a billionth of a dollar. */
const total = (costs: readonly number[]): number =>
  Math.round(costs.reduce((sum, cost) => sum + cost, 0) * 1e9) / 1e9;

interface Listed {
  family: string;
  decision?: { operation?: unknown; model?: unknown; requestId?: unknown; costUsd?: unknown };
}

function missingOf(provenance: Provenance | undefined): Listed[] {
  const missing = (provenance?.parameters as Record<string, unknown> | undefined)?.["missingClips"];
  if (!Array.isArray(missing)) return [];
  return missing.filter(
    (entry): entry is Listed =>
      entry !== null && typeof entry === "object" && typeof entry.family === "string",
  );
}

export function unusableSpend(run: RunRecord): UnusableSpend {
  const rejections = run.rejections ?? [];
  const rejectedCandidates = rejections.map((rejection, index): RejectedSpend => {
    const { costUsd = rejection.provenance ? rejection.provenance.costUsd : 0 } = rejection;
    return {
      id: rejection.id ?? `c${rejection.candidate}`,
      costUsd,
      failedChecks: [
        ...new Set(rejection.reasons.filter((r) => !r.passed && !r.shadow).map((r) => r.check)),
      ],
      costField: `rejections[${index}].costUsd`,
    };
  });
  const made = [
    ...run.candidates.map((c) => ({ id: c.id, provenance: c.provenance, rejected: false })),
    ...rejections.map((r, i) => ({
      id: rejectedCandidates[i]!.id,
      provenance: r.provenance,
      rejected: true,
    })),
  ];
  // A run decides a family once, so the family names its one call, whichever candidate made it.
  const families = new Map<string, MissingClipSpend>();
  for (const candidate of made) {
    for (const { family, decision } of missingOf(candidate.provenance)) {
      let entry = families.get(family);
      if (!entry) {
        const requestId = typeof decision?.requestId === "string" ? decision.requestId : undefined;
        const operation = typeof decision?.operation === "string" ? decision.operation : undefined;
        const payer =
          requestId === undefined
            ? undefined
            : made.find((m) =>
                m.provenance?.calls.some(
                  (call) => call.requestId === requestId && call.operation === operation,
                ),
              );
        entry = {
          family,
          costUsd: typeof decision?.costUsd === "number" ? decision.costUsd : 0,
          ...(operation !== undefined && { operation }),
          ...(typeof decision?.model === "string" && { model: decision.model }),
          ...(requestId !== undefined && { requestId }),
          ...(payer && { paidBy: payer.id }),
          inRejectedCandidate: payer?.rejected === true,
          candidates: [],
        };
        families.set(family, entry);
      }
      entry.candidates.push(candidate.id);
    }
  }
  const missingClips = [...families.values()];
  const stagedCandidatesUsd = total(run.candidates.map((c) => c.provenance.costUsd ?? 0));
  const rejectedCandidatesUsd = total(rejectedCandidates.map((r) => r.costUsd ?? 0));
  return {
    usd: total([
      rejectedCandidatesUsd,
      ...missingClips.filter((m) => !m.inRejectedCandidate).map((m) => m.costUsd),
    ]),
    rejectedCandidatesUsd,
    missingClipsUsd: total(missingClips.map((m) => m.costUsd)),
    rejectedCandidates,
    missingClips,
    stagedCandidatesUsd,
    outsideCandidatesUsd: Math.max(
      0,
      total([run.spentUsd, -stagedCandidatesUsd, -rejectedCandidatesUsd]),
    ),
    spentUsd: run.spentUsd,
  };
}

/** The total as lines of a run's text; none when nothing was rejected and no family is missing. */
export function formatUnusableSpend(spend: UnusableSpend): string[] {
  if (spend.rejectedCandidates.length === 0 && spend.missingClips.length === 0) return [];
  const usd = (n: number | null) => (n === null ? "covered by plan" : `$${n.toFixed(6)}`);
  return [
    `unusable spend ${usd(spend.usd)} of ${usd(spend.spentUsd)} spent`,
    ...(spend.rejectedCandidates.length > 0
      ? [
          `  rejected candidates ${usd(spend.rejectedCandidatesUsd)}: ${spend.rejectedCandidates.map((r) => `${r.id} ${usd(r.costUsd)}`).join(", ")}`,
        ]
      : []),
    ...(spend.missingClips.length > 0
      ? [
          `  missing clips ${usd(spend.missingClipsUsd)}: ${spend.missingClips.map((m) => `${m.family} ${usd(m.costUsd)}`).join(", ")}`,
        ]
      : []),
    // Not in the total: it holds the run's own prompt-policy check beside what failed.
    ...(spend.outsideCandidatesUsd > 0
      ? [
          `  outside staged and rejected candidates ${usd(spend.outsideCandidatesUsd)}: the prompt-policy check, candidates that failed to generate and failed calls`,
        ]
      : []),
  ];
}
