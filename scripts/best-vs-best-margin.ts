/**
 * The graded head-to-head's rules (#987): the judge's 7-level scale, each order's preference, the
 * margin measured from same-arm pairs and the win/tie rule. Pure: no call, no file.
 *
 * In each order the judge places the pair on a 7-level scale, from "the first shown is much closer
 * to the ask" (0) through "about the same" (3) to "the second shown is much closer" (6). Its answer
 * is the expected level (fractional). The order's preference is `3 − score` toward the first shown.
 * A step is one whole level: 1 slightly, 2 clearly, 3 much closer.
 */

/** The whole steps a margin can be. */
export const GRADED_STEPS = [1, 2, 3] as const;
/** The share of same-arm comparisons a margin may be reached in: above it, the step is noise. */
export const NOISE_RATE = 0.05;
const MIDDLE = 3;

/** The 7 levels of the scale, with `first` and `second` the names of the candidates shown. */
export function gradedLevels(first: string, second: string): string[] {
  return [
    `${first} is much closer to the ask than ${second}`,
    `${first} is clearly closer to the ask than ${second}`,
    `${first} is slightly closer to the ask than ${second}`,
    `${first} and ${second} are about the same distance from the ask`,
    `${second} is slightly closer to the ask than ${first}`,
    `${second} is clearly closer to the ask than ${first}`,
    `${second} is much closer to the ask than ${first}`,
  ];
}

/** An order's preference toward the candidate shown first, from the judge's expected level. */
export const preferenceOf = (score: number) => MIDDLE - score;

/** One order's graded answer. */
export interface GradedOrder {
  /** The arm (or file, in a same-arm pair) shown first. */
  shownFirst: string;
  /** The judge's expected level, 0 (first shown much closer) to 6 (second shown much closer). */
  score: number;
  /** The judge's probability per level, when it reports one. */
  probabilities?: Record<string, number>;
  /** The preference toward the pair's first member (`arms[0]`, `files[0]`): positive favours it. */
  toward: number;
}

/** A graded head-to-head of one subject: both orders' graded answers. */
export interface GradedHeadToHead {
  subject: string;
  arms: [string, string];
  ask?: string;
  /** `arms[0]` shown first, then `arms[1]` shown first; absent when a candidate made no image. */
  orders?: [GradedOrder, GradedOrder];
  /** The arms whose candidate made no image (no call was made). */
  noImage?: string[];
  costUsd: number;
}

/** Two candidates of one arm and settings, judged as a head-to-head: any preference is noise. */
export interface SameArmPair {
  arm: string;
  subject: string;
  /** The two candidates' files; the same file twice where the arm has one candidate a subject. */
  files: [string, string];
  orders: [GradedOrder, GradedOrder];
  costUsd: number;
}

export type TieReason = "within-margin" | "orders-disagree" | "no-image";

export interface GradedOutcome {
  /** The winning arm, or `tie`. */
  winner: string;
  reason?: TieReason;
}

/**
 * A pair's outcome under `margin` (`null`: no step is clear of noise, so every pair ties): a win
 * only when both orders favour the same arm by at least the margin. Otherwise a tie: the orders
 * disagree when they favour different arms and one reaches the margin, else it is within the margin.
 */
export function gradedOutcome(h: GradedHeadToHead, margin: number | null): GradedOutcome {
  if (h.orders === undefined) {
    const missing = h.noImage ?? [];
    if (missing.length === 1) return { winner: h.arms.find((a) => a !== missing[0])! };
    return { winner: "tie", reason: "no-image" };
  }
  const [one, two] = h.orders.map((o) => o.toward) as [number, number];
  if (margin !== null) {
    if (one >= margin && two >= margin) return { winner: h.arms[0] };
    if (one <= -margin && two <= -margin) return { winner: h.arms[1] };
  }
  const opposite = (one > 0 && two < 0) || (one < 0 && two > 0);
  const reaches = margin !== null && Math.max(Math.abs(one), Math.abs(two)) >= margin;
  return { winner: "tie", reason: opposite && reaches ? "orders-disagree" : "within-margin" };
}

/** One step's rates among same-arm pairs. */
export interface StepRate {
  step: number;
  /** The share of comparisons (one order's answer) whose preference reaches the step. */
  comparisons: number;
  /** The share of pairs whose two orders both favour the same candidate by the step. */
  pairs: number;
}

export interface MarginMeasure {
  /** Same-arm pairs of two candidates and their comparisons (two per pair) measured. */
  pairs: number;
  comparisons: number;
  /**
   * Pairs of a candidate with itself (an arm with one candidate a subject), kept as recorded but not
   * measured: identical images show only the judge's repeat noise, not two candidates' difference.
   */
  selfPairs: number;
  rates: StepRate[];
  /** The smallest step reached in at most `NOISE_RATE` of comparisons, or `null` when none is. */
  margin: number | null;
  /** False when no pair is of two candidates: the margin is unmeasured (`margin` is `null`). */
  measured: boolean;
}

/** The margin from same-arm pairs of two candidates; a candidate against itself is not measured. */
export function measureMargin(recorded: readonly SameArmPair[]): MarginMeasure {
  const pairs = recorded.filter((p) => p.files[0] !== p.files[1]);
  const answers = pairs.flatMap((p) => p.orders.map((o) => o.toward));
  const share = (n: number, of: number) => (of === 0 ? 0 : n / of);
  const rates = GRADED_STEPS.map((step) => ({
    step,
    comparisons: share(answers.filter((t) => Math.abs(t) >= step).length, answers.length),
    pairs: share(
      pairs.filter((p) => {
        const [a, b] = p.orders.map((o) => o.toward) as [number, number];
        return (a >= step && b >= step) || (a <= -step && b <= -step);
      }).length,
      pairs.length,
    ),
  }));
  return {
    pairs: pairs.length,
    comparisons: answers.length,
    selfPairs: recorded.length - pairs.length,
    rates,
    measured: pairs.length > 0,
    margin:
      pairs.length === 0
        ? null
        : (rates.find((r) => r.comparisons <= NOISE_RATE + 1e-12)?.step ?? null),
  };
}
