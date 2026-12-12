// The graded head-to-head's rules (#987, scripts/best-vs-best-margin.ts): a win needs both orders
// to favour one arm by the margin, and the margin is the smallest step same-arm pairs reach in at
// most 5% of comparisons.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  gradedOutcome,
  measureMargin,
  preferenceOf,
  type GradedHeadToHead,
  type SameArmPair,
} from "../../scripts/best-vs-best-margin.ts";

const order = (toward: number) => ({ shownFirst: "x", score: 3 - toward, toward });
const pair = (one: number, two: number): GradedHeadToHead => ({
  subject: "s",
  arms: ["a", "b"],
  orders: [order(one), order(two)],
  costUsd: 0,
});

test("an order's preference is toward the first shown: level 0 is +3, the middle 0, level 6 −3", () => {
  assert.deepEqual([0, 3, 6, 1.5].map(preferenceOf), [3, 0, -3, 1.5]);
});

test("a win needs both orders to favour the same arm by at least the margin", () => {
  assert.deepEqual(gradedOutcome(pair(2, 2), 2), { winner: "a" });
  assert.deepEqual(gradedOutcome(pair(-2, -2.5), 2), { winner: "b" });
  assert.deepEqual(gradedOutcome(pair(2, 1.99), 2), { winner: "tie", reason: "within-margin" });
  assert.deepEqual(gradedOutcome(pair(0.5, 0.5), 1), { winner: "tie", reason: "within-margin" });
});

test("a tie's reason: the orders disagree only when they favour different arms and one reaches the margin", () => {
  assert.deepEqual(gradedOutcome(pair(2, -0.2), 2), { winner: "tie", reason: "orders-disagree" });
  assert.deepEqual(gradedOutcome(pair(1.9, -0.2), 2), { winner: "tie", reason: "within-margin" });
  assert.deepEqual(gradedOutcome(pair(-3, 3), 1), { winner: "tie", reason: "orders-disagree" });
});

test("with no margin every judged pair ties; a missing image keeps the forced pick's rule", () => {
  assert.deepEqual(gradedOutcome(pair(3, 3), null), { winner: "tie", reason: "within-margin" });
  const missing = (noImage: string[]) => ({ ...pair(0, 0), orders: undefined, noImage });
  assert.deepEqual(gradedOutcome(missing(["a"]), 1), { winner: "b" });
  assert.deepEqual(gradedOutcome(missing(["a", "b"]), 1), { winner: "tie", reason: "no-image" });
});

const sameArm = (one: number, two: number, file = "f2"): SameArmPair => ({
  arm: "a",
  subject: "s",
  files: ["f1", file],
  orders: [order(one), order(two)],
  costUsd: 0,
});

test("the margin is the smallest step reached in at most 5% of same-arm comparisons", () => {
  // 20 pairs, 40 comparisons: 2 at step 1 is 5% (the bar), 3 is 7.5%.
  const quiet = Array.from({ length: 20 }, () => sameArm(0.2, -0.3));
  const atBar = [sameArm(1, 1), ...quiet.slice(1)];
  const m = measureMargin(atBar);
  assert.equal(m.margin, 1);
  assert.deepEqual(
    m.rates.map((r) => [r.step, r.comparisons, r.pairs]),
    [
      [1, 0.05, 0.05],
      [2, 0, 0],
      [3, 0, 0],
    ],
  );
  const over = measureMargin([sameArm(1, 1), sameArm(-1.2, 0), ...quiet.slice(2)]);
  assert.equal(over.margin, 2);
  assert.equal(over.rates[0]!.pairs, 0.05);
});

test("no step clear of noise gives no margin", () => {
  const noisy = measureMargin([sameArm(3, 3), sameArm(-3, 3)]);
  assert.equal(noisy.margin, null);
  assert.equal(noisy.measured, true);
  assert.equal(measureMargin([]).margin, null);
});

test("a candidate against itself measures no margin: only pairs of two candidates count", () => {
  const self = measureMargin([sameArm(0, 0, "f1"), sameArm(0.1, 0, "f1")]);
  assert.deepEqual([self.measured, self.margin, self.pairs, self.selfPairs], [false, null, 0, 2]);
  const mixed = measureMargin([sameArm(0, 0, "f1"), sameArm(3, 3), sameArm(3, 3)]);
  assert.deepEqual(
    [mixed.measured, mixed.margin, mixed.pairs, mixed.selfPairs],
    [true, null, 2, 1],
  );
});
