/**
 * The report step of the best-vs-best bench (#873): turns each test's `results.json` into what a
 * person reads, without any model call.
 *
 * `node scripts/best-vs-best-report.ts [test ...]` (default: every directory under
 * `bench/best-vs-best` holding a `results.json`) writes into each test's directory
 * `table.md` and `summary.json` (per arm: pass rate, each check's passes, head-to-head, cost, time;
 * #987: the margin measured from same-arm pairs and the head-to-head under it, beside the forced pick),
 * `contact.png` (one row per subject, each candidate over a checkerboard with its model, verdict and
 * head-to-head outcome under it, readable on a phone) and `spot-check.md` (at most 10 subjects for a
 * person to look at: the judge and the checks disagreeing first, then ties).
 *
 * `BEST_VS_BEST_OUT` overrides the bench directory (for trying the report on a fixture).
 */
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { drawText } from "../src/image/digits.ts";
import { createRaster, decodeImage, encodePng } from "../src/image/raster.ts";
import type { Raster } from "../src/image/raster.ts";
import { resampleTo } from "../src/image/resample.ts";
import { blit } from "../src/sheet/import.ts";
import { checker, OUT, reportedQuality } from "./best-vs-best-lib.ts";
import type { Results } from "./best-vs-best-lib.ts";
import { gradedOutcome, measureMargin, NOISE_RATE } from "./best-vs-best-margin.ts";
import type { MarginMeasure } from "./best-vs-best-margin.ts";
import { requireFetched } from "./lfs-fetched.ts";

const CELL = 160;
const PAD = 8;
const SCALE = 2;
const LINE = 5 * SCALE + 3;
const LABEL_H = 3 * LINE + 4;
const MAX_SPOTS = 10;
const INK = [30, 30, 36, 255];
const GOOD = [20, 120, 50, 255];
const BAD = [170, 30, 30, 255];

const fmt = (usd: number) => `$${usd.toFixed(3)}`;

type Outcome = "win" | "loss" | "tie";

/** The outcome of `arm` in one head-to-head it took part in. */
const outcomeIn = (h: Results["headToHead"][number], arm: string): Outcome =>
  h.winner === "tie" ? "tie" : h.winner === arm ? "win" : "loss";

/** The outcomes of `arm` in every head-to-head of `subject` (one per opposing arm). */
const outcomesOf = (r: Results, subject: string, arm: string): Outcome[] =>
  r.headToHead
    .filter((h) => h.subject === subject && h.arms.includes(arm))
    .map((h) => outcomeIn(h, arm));

function shortModel(model: string): string {
  const id = model.split("/").pop() ?? model;
  const banana = /nano-banana-?(\w*)/.exec(id);
  if (banana) return `nb${banana[1]}`;
  if (id.includes("gpt-image")) return "gpt";
  if (id.includes("flux")) return "flux";
  return id.replace(/[^a-z0-9]+/gi, "-").slice(0, 8);
}

/** The font's glyph set only: other characters become `-` (a space is blank). */
const letters = (s: string) => s.toLowerCase().replace(/[^a-z0-9\-:_. ]/g, "-");

/** How many of `values` are each value, as `{ value: count }`. */
const countBy = (values: string[]) =>
  values.reduce<Record<string, number>>((o, v) => ({ ...o, [v]: (o[v] ?? 0) + 1 }), {});

/** #987: the margin from the test's same-arm pairs, when it has them. */
const marginOf = (r: Results) => (r.sameArm === undefined ? undefined : measureMargin(r.sameArm));

/** #987: `arm`'s wins, losses and ties under the margin, the ties by reason. */
function underMargin(r: Results, arm: string, margin: number | null) {
  const mine = (r.graded ?? []).filter((h) => h.arms.includes(arm));
  const outcomes = mine.map((h) => gradedOutcome(h, margin));
  const ties = outcomes.filter((o) => o.winner === "tie");
  return {
    wins: outcomes.filter((o) => o.winner === arm).length,
    losses: outcomes.filter((o) => o.winner !== arm && o.winner !== "tie").length,
    ties: ties.length,
    tieReasons: {
      withinMargin: ties.filter((o) => o.reason === "within-margin").length,
      ordersDisagree: ties.filter((o) => o.reason === "orders-disagree").length,
      noImage: ties.filter((o) => o.reason === "no-image").length,
    },
  };
}

/** #987: a margin pooled from other tests with the same judge, for a test that measures none. */
interface Borrowed {
  from: string[];
  measure: MarginMeasure;
}

/**
 * #987: the margin a test's pairs are judged under. Its own when it has same-arm pairs of two
 * candidates; otherwise the margin pooled from `others`' pairs of two candidates with the same judge,
 * labelled as borrowed, or none (no margin count) when no such test exists.
 */
function borrowedFor(r: Results, others: readonly Results[]): Borrowed | undefined {
  const own = marginOf(r);
  if (own === undefined || own.measured) return undefined;
  const donors = others.filter(
    (o) => o.test !== r.test && o.judge === r.judge && marginOf(o)?.measured === true,
  );
  if (donors.length === 0) return undefined;
  return {
    from: donors.map((o) => o.test),
    measure: measureMargin(donors.flatMap((o) => o.sameArm ?? [])),
  };
}

function summarize(r: Results, borrowed?: Borrowed) {
  const margin = marginOf(r);
  const applied =
    margin === undefined
      ? undefined
      : margin.measured
        ? { margin: margin.margin, from: "own" as const }
        : borrowed && { margin: borrowed.measure.margin, from: borrowed.from };
  const arms = Object.entries(r.arms).map(([arm, info]) => {
    const mine = r.candidates.filter((c) => c.arm === arm);
    const passes = mine.filter((c) => c.passed).length;
    const cost = mine.reduce((s, c) => s + c.call.costUsd, 0);
    const checks = Object.fromEntries(
      Object.keys(r.checks).map((id) => [id, mine.filter((c) => c.checks[id]?.passed).length]),
    );
    const count = (o: Outcome) =>
      r.headToHead.filter((h) => h.arms.includes(arm) && outcomeIn(h, arm) === o).length;
    return {
      arm,
      model: info.model,
      settings: info.settings,
      candidates: mine.length,
      passes,
      passRate: mine.length === 0 ? 0 : passes / mine.length,
      checks,
      reportedQuality: countBy(mine.map(reportedQuality)),
      ...(r.checks["art-size"] === undefined &&
        mine.some((c) => c.artSize) && {
          atAskedSize: mine.filter((c) => c.artSize?.atAskedSize).length,
        }),
      ...(r.checks["drawn"] !== undefined && {
        faults: {
          drawing: mine.filter((c) => c.fault === "drawing").length,
          matte: mine.filter((c) => c.fault === "matte").length,
        },
      }),
      headToHead: { wins: count("win"), losses: count("loss"), ties: count("tie") },
      ...(r.graded !== undefined &&
        applied !== undefined && { marginHeadToHead: underMargin(r, arm, applied.margin) }),
      totalCostUsd: cost,
      costPerPassUsd: passes === 0 ? null : cost / passes,
      meanCallSeconds:
        mine.length === 0 ? 0 : mine.reduce((s, c) => s + c.call.ms, 0) / mine.length / 1000,
    };
  });
  return {
    test: r.test,
    title: r.title,
    judge: r.judge,
    ...(margin && { margin }),
    ...(borrowed && { borrowedMargin: borrowed }),
    ...(applied && { appliedMargin: applied }),
    arms,
  };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/** #987: the margin's section of a test's table. */
function marginLines(s: ReturnType<typeof summarize>): string[] {
  const m = s.margin;
  if (m === undefined) return [];
  const b = s.borrowedMargin;
  const line = (cells: unknown[]) => `| ${cells.join(" | ")} |`;
  const steps = (n: number) => `${n} step${n === 1 ? "" : "s"}`;
  const rateLines = (x: MarginMeasure) => [
    line([
      "step",
      "same-arm comparisons reaching it",
      "same-arm pairs with both orders reaching it",
    ]),
    line(["---", "---", "---"]),
    ...x.rates.map((r) => line([r.step, pct(r.comparisons), pct(r.pairs)])),
  ];
  return [
    "Margin (#987):",
    "",
    `The judge places each pair on a 7-level scale in each order, from much closer (3 steps) through clearly (2) and slightly (1) to about the same (0). Pairs of two candidates of the same arm and settings measure the noise: the margin is the smallest step they reach in at most ${NOISE_RATE * 100}% of comparisons (one per order).`,
    "",
    ...(m.measured
      ? [
          `${m.pairs} same-arm pairs of two candidates, ${m.comparisons} comparisons:`,
          "",
          ...rateLines(m),
          "",
          `Margin: ${m.margin === null ? "none: every step is reached in more than 5% of same-arm comparisons, so every pair ties" : steps(m.margin)}.`,
        ]
      : [
          `Margin: unmeasured in this test. Each arm has one candidate a subject and no image is made, so it has no pair of two candidates.${m.selfPairs > 0 ? ` Its ${m.selfPairs} recorded pairs of a candidate against itself show only the judge's repeat noise on identical images and are not measured.` : ""}`,
          "",
          ...(b === undefined
            ? [
                "No test with the same judge has a measured margin, so no count under a margin is given.",
              ]
            : [
                `The margin applied here is borrowed: measured from the same judge's same-arm pairs of two candidates pooled over ${b.from.map((t) => `\`${t}\``).join(", ")} (${b.measure.pairs} pairs, ${b.measure.comparisons} comparisons):`,
                "",
                ...rateLines(b.measure),
                "",
                `Borrowed margin: ${b.measure.margin === null ? "none, so every pair ties" : steps(b.measure.margin)}. The maintainer may decide otherwise for this test.`,
              ]),
        ]),
    "",
    "A pair is a win only when both orders favour the same arm by at least the margin; otherwise a tie, within the margin or with the orders disagreeing (one order favours each arm and one reaches the margin).",
    "",
  ];
}

function tableOf(r: Results, s: ReturnType<typeof summarize>): string {
  const pixel = s.arms.some((a) => a.atAskedSize !== undefined);
  const faults = s.arms.some((a) => a.faults !== undefined);
  const pixelSize = r.candidates.some((c) => c.artSize);
  const graded = s.arms.some((a) => a.marginHeadToHead !== undefined);
  const header = [
    "arm",
    "model and settings",
    "candidates",
    "passes",
    ...Object.keys(r.checks),
    ...(pixel ? ["at asked size"] : []),
    ...(faults ? ["drawing faults", "matte faults"] : []),
    "reported quality",
    graded ? "forced-pick h2h w/l/t" : "h2h w/l/t",
    ...(graded ? ["margin h2h w/l/t", "ties within margin / orders disagree"] : []),
    "total cost",
    "cost per pass",
    "mean s per call",
  ];
  const rows = s.arms.map((a) => [
    a.arm,
    `${a.model} ${a.settings}`.trim(),
    a.candidates,
    `${a.passes} (${(a.passRate * 100).toFixed(0)}%)`,
    ...Object.keys(r.checks).map((id) => a.checks[id]),
    ...(pixel ? [a.atAskedSize ?? 0] : []),
    ...(faults ? [a.faults?.drawing ?? 0, a.faults?.matte ?? 0] : []),
    Object.entries(a.reportedQuality)
      .map(([q, n]) => `${q} ×${n}`)
      .join(", "),
    `${a.headToHead.wins}/${a.headToHead.losses}/${a.headToHead.ties}`,
    ...(graded
      ? a.marginHeadToHead === undefined
        ? ["-", "-"]
        : [
            `${a.marginHeadToHead.wins}/${a.marginHeadToHead.losses}/${a.marginHeadToHead.ties}`,
            `${a.marginHeadToHead.tieReasons.withinMargin} / ${a.marginHeadToHead.tieReasons.ordersDisagree}${a.marginHeadToHead.tieReasons.noImage > 0 ? ` (${a.marginHeadToHead.tieReasons.noImage} no image)` : ""}`,
          ]
      : []),
    fmt(a.totalCostUsd),
    a.costPerPassUsd === null ? "none" : fmt(a.costPerPassUsd),
    a.meanCallSeconds.toFixed(1),
  ]);
  const line = (cells: unknown[]) => `| ${cells.join(" | ")} |`;
  return [
    `# ${r.title}`,
    "",
    `Ask: ${r.ask}`,
    "",
    `Judge: ${r.judge}`,
    "",
    line(header),
    line(header.map(() => "---")),
    ...rows.map(line),
    "",
    ...marginLines(s),
    "Checks:",
    ...Object.entries(r.checks).map(([id, d]) => `- ${id}: ${d}`),
    ...(pixel
      ? [
          "- at asked size (#872): the recovered art is 40 to 56 px tall; a column of its own, not part of the pass",
        ]
      : []),
    ...(faults
      ? [
          "- drawing faults: candidates whose drawn decision failed; matte faults: candidates whose drawn decision passed but whose cut-out failed",
        ]
      : []),
    "- reported quality: the quality the provider reported it made each candidate at (#915); `none`: the provider reports no quality (Gemini models); `not recorded`: no output record",
    ...(graded
      ? [
          "- forced-pick h2h: each order a forced pick, a win when both orders agree (the committed head-to-head); margin h2h: the graded head-to-head under the margin (#987)",
        ]
      : []),
    "",
    "Candidates:",
    "",
    line([
      "subject",
      "arm",
      "reported quality",
      "asked",
      "returned",
      ...(pixelSize ? ["art size"] : []),
      "result",
    ]),
    line(["---", "---", "---", "---", "---", ...(pixelSize ? ["---"] : []), "---"]),
    ...r.candidates.map((c) => {
      const o = c.call.output;
      const text = (x: object | undefined) =>
        x === undefined
          ? "-"
          : Object.entries(x)
              .map(([k, v]) => `${k} ${String(v)}`)
              .join(", ");
      const failing = Object.entries(c.checks)
        .filter(([, v]) => !v.passed)
        .map(([id]) => id);
      return line([
        c.subject,
        c.arm,
        reportedQuality(c),
        text(o?.requested),
        text(o?.returned),
        ...(pixelSize ? [c.artSize ? `${c.artSize.width}x${c.artSize.height}` : "-"] : []),
        c.error
          ? `no image: ${c.error.replace(/\|/g, "/").slice(0, 80)}`
          : Object.keys(c.checks).length === 0
            ? "not checked"
            : c.passed
              ? "pass"
              : `fail: ${failing.join(", ")}`,
      ]);
    }),
    ...(r.extraCalls.length > 0
      ? [
          "",
          "Other calls:",
          ...r.extraCalls.map(
            (c) => `- ${c.what}: ${c.model}, ${fmt(c.costUsd)}, ${(c.ms / 1000).toFixed(1)} s`,
          ),
        ]
      : []),
    "",
    ...(r.notes.length > 0 ? ["Notes:", ...r.notes.map((n) => `- ${n}`), ""] : []),
  ].join("\n");
}

async function contactOf(dir: string, r: Results): Promise<Raster> {
  const subjects = [...new Set(r.candidates.map((c) => c.subject))];
  const rows = subjects.map((s) => r.candidates.filter((c) => c.subject === s));
  const cols = Math.max(1, ...rows.map((x) => x.length));
  const out = createRaster(PAD + cols * (CELL + PAD), PAD + rows.length * (CELL + LABEL_H + PAD));
  out.data.fill(255);
  for (const [ri, row] of rows.entries()) {
    for (const [ci, c] of row.entries()) {
      const x = PAD + ci * (CELL + PAD);
      const y = PAD + ri * (CELL + LABEL_H + PAD);
      blit(out, checker(CELL, CELL), x, y);
      const file = join(dir, c.shown ?? c.file);
      if (!c.error && existsSync(file)) {
        const img = decodeImage(new Uint8Array(await readFile(file)));
        const k = Math.min(CELL / img.width, CELL / img.height);
        const size = {
          width: Math.max(1, Math.round(img.width * k)),
          height: Math.max(1, Math.round(img.height * k)),
        };
        const fitted = resampleTo(img, k, { x: 0, y: 0 }, size, "crisp");
        blit(out, fitted, x + ((CELL - size.width) >> 1), y + ((CELL - size.height) >> 1));
      }
      const failing = Object.entries(c.checks)
        .filter(([, v]) => !v.passed)
        .map(([id]) => letters(id).slice(0, 4));
      const outcomes = outcomesOf(r, c.subject, c.arm);
      const outcome = outcomes.join(" ") || "-";
      const verdict = c.passed ? "pass" : `fail ${failing.join(" ") || (c.error ? "error" : "")}`;
      const lines: Array<[string, readonly number[]]> = [
        [shortModel(r.arms[c.arm]?.model ?? c.call.model), INK],
        [verdict, c.passed ? GOOD : BAD],
        [
          outcome,
          outcomes.length > 0 && outcomes.every((o) => o === "win")
            ? GOOD
            : outcomes.length > 0 && outcomes.every((o) => o === "loss")
              ? BAD
              : INK,
        ],
      ];
      const fits = Math.floor((CELL + 1) / 4 / SCALE);
      lines.forEach(([text, color], i) => {
        const t = text.slice(0, fits);
        drawText(out, t, x, y + CELL + 3 + i * LINE, SCALE, color);
      });
    }
  }
  return out;
}

function spotCheck(r: Results): string {
  const spots: Array<{ subject: string; why: string; files: string[] }> = [];
  const pick = (h: Results["headToHead"][number], why: string) => {
    const files = r.candidates
      .filter((c) => c.subject === h.subject && h.arms.includes(c.arm))
      .map((c) => c.file);
    spots.push({ subject: h.subject, why, files });
  };
  const mine = (h: Results["headToHead"][number], arm: string) =>
    r.candidates.filter((c) => c.subject === h.subject && c.arm === arm);
  for (const h of r.headToHead) {
    if (h.winner === "tie") continue;
    const loser = h.arms.find((a) => a !== h.winner) ?? "";
    const w = mine(h, h.winner);
    const l = mine(h, loser);
    if (l.length > 0 && l.every((c) => c.passed))
      pick(
        h,
        w.some((c) => !c.passed)
          ? `the judge chose ${h.winner}, which failed checks, over ${loser}, which passed every check`
          : `${loser} passed every check but lost to ${h.winner}`,
      );
    else if (w.some((c) => !c.passed))
      pick(h, `${h.winner} failed a check but won the head-to-head against ${loser}`);
  }
  for (const h of r.headToHead) if (h.winner === "tie") pick(h, "head-to-head tie");
  const body = spots
    .slice(0, MAX_SPOTS)
    .map((s) => `- ${s.subject}: ${s.why}\n${s.files.map((f) => `  - ${f}`).join("\n")}`);
  return [
    `# Spot check: ${r.title}`,
    "",
    ...(body.length > 0 ? body : ["Nothing to check: no disagreement and no tie."]),
    "",
  ].join("\n");
}

const root = process.env["BEST_VS_BEST_OUT"] ?? OUT;
const tests =
  process.argv.length > 2
    ? process.argv.slice(2)
    : (await readdir(root, { withFileTypes: true }))
        .filter((e) => e.isDirectory() && existsSync(join(root, e.name, "results.json")))
        .map((e) => e.name);
const read = async (test: string) =>
  JSON.parse(await readFile(join(root, test, "results.json"), "utf8")) as Results;
// #987: every test's same-arm pairs, for a test whose margin is borrowed.
const all = await Promise.all(
  (await readdir(root, { withFileTypes: true }))
    .filter((e) => e.isDirectory() && existsSync(join(root, e.name, "results.json")))
    .map((e) => read(e.name)),
);
for (const test of tests) {
  const dir = join(root, test);
  requireFetched(dir);
  const results = await read(test);
  const summary = summarize(results, borrowedFor(results, all));
  await writeFile(join(dir, "table.md"), tableOf(results, summary));
  await writeFile(join(dir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  await writeFile(join(dir, "contact.png"), encodePng(await contactOf(dir, results)));
  await writeFile(join(dir, "spot-check.md"), spotCheck(results));
  console.log(`${test}: wrote table.md, summary.json, contact.png, spot-check.md`);
}
