/**
 * #918's before and after counts: Nano Banana 3 on #873's committed results (`walk/`, `style/`,
 * arm `nb3`) against #918's after-runs (`walk-918/`, `style-918/`, arm `nb3-918`; each first
 * attempt, `walk-918-first/` and `style-918-first/`, kept as evidence), on the same checks. Writes `bench/nb3-hold/summary.json` and prints it. No call is made.
 *
 *   node scripts/nb3-hold-report.ts
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OUT, ROOT, type Results } from "./best-vs-best-lib.ts";

const load = async (test: string) =>
  JSON.parse(await readFile(join(OUT, test, "results.json"), "utf8")) as Results;

const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 10000) / 10000;

function walkCounts(r: Results, arm: string) {
  const cs = r.candidates.filter((c) => c.arm === arm);
  const passed = (id: string) => cs.filter((c) => c.checks[id]?.passed === true).length;
  return {
    strips: cs.length,
    noImage: cs.filter((c) => c.error).length,
    passes: cs.filter((c) => c.passed).length,
    facing: {
      passed: passed("facing"),
      wrong: cs.filter((c) => c.checks["facing"]?.passed === false).length,
    },
    animationQa: passed("animation-qa"),
    // A strip whose animation QA names a silhouette change outside the walk's 0.01..0.4.
    silhouetteOver: cs.filter((c) => /silhouette/.test(c.checks["animation-qa"]?.detail ?? ""))
      .length,
    legMotion: passed("leg-motion"),
    passingPose: passed("passing-pose"),
    cutOut: passed("cut-out"),
    generationUsd: sum(cs.map((c) => c.call.costUsd)),
  };
}

function styleCounts(r: Results, arm: string) {
  const cs = r.candidates.filter((c) => c.arm === arm);
  const against = (other: string) => {
    const hs = r.headToHead.filter((h) => h.arms.includes(arm) && h.arms.includes(other));
    return {
      wins: hs.filter((h) => h.winner === arm).length,
      losses: hs.filter((h) => h.winner === other).length,
      ties: hs.filter((h) => h.winner === "tie").length,
    };
  };
  return {
    candidates: cs.length,
    styleScorePasses: cs.filter((c) => c.checks["style"]?.passed === true).length,
    meanStyleScore:
      Math.round(
        (sum(cs.map((c) => c.checks["style"]?.value ?? 0)) / Math.max(cs.length, 1)) * 1000,
      ) / 1000,
    headToHead: { default: against("default"), "default-8": against("default-8") },
    generationUsd: sum(cs.map((c) => c.call.costUsd)),
    headToHeadUsd: sum(r.headToHead.filter((h) => h.arms.includes(arm)).map((h) => h.costUsd)),
  };
}

const summary = {
  judge: (await load("walk")).judge,
  walk: {
    before: walkCounts(await load("walk"), "nb3"),
    firstAttempt: walkCounts(await load("walk-918-first"), "nb3-918"),
    after: walkCounts(await load("walk-918"), "nb3-918"),
  },
  style: {
    before: styleCounts(await load("style"), "nb3"),
    firstAttempt: styleCounts(await load("style-918-first"), "nb3-918"),
    after: existsSync(join(OUT, "style-918", "results.json"))
      ? styleCounts(await load("style-918"), "nb3-918")
      : undefined,
  },
};
await mkdir(join(ROOT, "bench/nb3-hold"), { recursive: true });
await writeFile(join(ROOT, "bench/nb3-hold/summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify(summary, null, 2));
