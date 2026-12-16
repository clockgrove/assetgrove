/**
 * The live measure of the style check's decision-model judges (#871): the 64 candidates #867
 * committed (bench/nano-banana-3/style-references/before-886, 32 on each image arm), judged by the
 * set audit's own `scoreStyle` (src/commands/audit.ts) on each model asked for, next to the
 * `google/gemini-3-flash` scores committed in bench/style-references/before-886. Neutral and
 * synthetic: the made-up linocut look, generic subjects, nothing from any game. Image 1 is the
 * candidate, then the three held-out judge anchors (bench/nano-banana-3/style-references/seed); no
 * bible, no peers, as the committed scores were made.
 *
 * - `node scripts/style-decision-bench.ts --model <id> [--model <id> ...]` judges every candidate
 *   once per model and writes bench/style-decision/results.json and README.md.
 *   Every model but `google/gemini-3-flash` (the committed judge, asked as a vision model) is asked
 *   as a gateway decision model, whether or not src/decision-models.ts lists it. Models run side
 *   by side, each one candidate at a time. A candidate that already has a result for a model is
 *   skipped, so a rerun pays only for what is missing; `--again` judges the models given anew and
 *   `--retry-refused` judges their refused candidates again. A model whose first call fails is
 *   dropped with the provider's reason; a later failed call is recorded as a refusal on its
 *   candidate, and five in a row stop the model.
 * - `--dry` checks the inputs and anchor hashes and prints the plan, making no call.
 * - `--tables` regenerates the summary and README from results.json, making no call.
 *
 * Each model's pass threshold is also fitted to the committed pass or fail: the threshold with the
 * most agreement (the one nearest 0.7 among ties), its leave-one-out estimate (each candidate
 * judged at the threshold fitted to the other 63) and each arm judged at the other arm's threshold.
 *
 * Needs VERCEL_AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint the provider is
 * pointed at (a relay). The real checks' ledger (`ASSETGROVE_REAL_LEDGER`) counts every call.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { STYLE_LEVELS, scoreStyle } from "../src/commands/audit.ts";
import { DECISION_MODELS, type DecisionModel } from "../src/decision-models.ts";
import { loadReference, sha256 } from "../src/request.ts";
import { defaultRoutes } from "../src/routes.ts";
import type { Routes } from "../src/routes.ts";
import type { LoadedReference } from "../src/types.ts";
import { realBudget } from "../test/real/budget.ts";
import { requireFetched } from "./lfs-fetched.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CANDIDATES = join(ROOT, "bench/nano-banana-3/style-references/before-886");
const SEED = join(ROOT, "bench/nano-banana-3/style-references/seed");
const ANCHORS = ["art-3.png", "art-5.png", "art-6.png"];
const OUT_DIR = join(ROOT, "bench/style-decision");
const RESULTS = join(OUT_DIR, "results.json");
const README = join(OUT_DIR, "README.md");
const PASS_SCORE = 0.7;
/** The committed judge, asked again as a vision model only to measure its spend and its noise. */
const FLASH_MODEL = "google/gemini-3-flash";
/** Refusals in a row that stop a model: an outage, not the model, refuses that often. */
const REFUSALS_IN_A_ROW = 5;
/** Each model's cap: far above its expected spend, well under the run cap they share. */
const CAP_USD = { decision: 0.3, flash: 0.5 } as const;

type Arm = "default" | "nano-banana-3";
type Style = "with" | "without";
type Judge = "decision-model" | "vision-model";

const ARMS: Array<{ arm: Arm; committed: string }> = [
  { arm: "default", committed: "bench/style-references/before-886/results.json" },
  {
    arm: "nano-banana-3",
    committed: "bench/style-references/before-886/results-google-gemini-nano-banana-3.json",
  },
];
const KINDS = { character: ["gardener", "owl"], prop: ["lantern", "bucket"] } as const;
const GROUPS = (["default", "nano-banana-3"] as const).flatMap((arm) =>
  (["without", "with"] as const).map((style) => ({ arm, style })),
);

interface Judged {
  score: number;
  passed: boolean;
  reason: string;
  requestId: string;
  costUsd: number;
  costSource: string;
  /** The call's wall time; absent on the results of 2026-12-10, which did not measure it. */
  latencyMs?: number;
  confidence?: number;
  probabilities?: Record<string, number>;
}
/** A call that failed: the provider's reason, as the product reported it. */
interface Refused {
  refused: string;
  at: string;
}
type Outcome = Judged | Refused;
interface Row {
  arm: Arm;
  kind: "character" | "prop";
  style: Style;
  subject: string;
  candidate: string;
  file: string;
  sha256: string;
  committed: { model: string; score: number; passed: boolean };
  judged: Record<string, Outcome>;
}
interface Anchor {
  file: string;
  sha256: string;
}
interface Method {
  committedJudge: string;
  passScore: number;
  anchors: Anchor[];
  levels: string[];
  /** Each model judged: how it was asked and when its last result was written. */
  models: Record<string, { judge: Judge; date: string }>;
  /** Each model dropped after its first call failed, with the provider's reason. */
  dropped: Record<string, Refused>;
}
interface Saved {
  method: Method;
  rows: Row[];
}

interface CommittedResults {
  method: { art: Array<{ file: string; sha256: string; use: string }> };
  [kind: string]: unknown;
}

const isJudged = (o: Outcome | undefined): o is Judged => o !== undefined && "score" in o;
const judgeOf = (model: string): Judge =>
  model === FLASH_MODEL ? "vision-model" : "decision-model";

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

/** The judge anchors' hashes, which both committed results must agree on with the files on disk. */
async function anchorHashes(committed: Array<{ arm: Arm; results: CommittedResults }>) {
  const anchors: Anchor[] = [];
  for (const file of ANCHORS) {
    const hash = sha256(new Uint8Array(await readFile(join(SEED, file))));
    for (const { arm, results } of committed) {
      const entry = results.method.art.find((a) => a.file === file);
      if (entry?.use !== "judge anchor" || entry.sha256 !== hash)
        throw new Error(`anchor ${file} differs from the ${arm} results' sha256; stop`);
    }
    anchors.push({ file, sha256: hash });
  }
  return anchors;
}

/** One row per candidate, in a fixed order, with its committed score. */
async function candidateRows(
  committed: Array<{ arm: Arm; results: CommittedResults }>,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (const { arm, results } of committed) {
    for (const kind of ["character", "prop"] as const) {
      for (const style of ["with", "without"] as const) {
        const scores = (
          results[kind] as Record<
            Style,
            {
              scores: Array<{
                subject: string;
                model: string;
                candidate: string;
                score: number;
                passed: boolean;
              }>;
            }
          >
        )[style].scores;
        for (const subject of KINDS[kind]) {
          for (const n of [1, 2, 3, 4]) {
            const candidate = `c${n}`;
            const file = `${arm}/${kind}-${style}-${subject}-${candidate}.png`;
            const s = scores.find((x) => x.subject === subject && x.candidate === candidate);
            if (s === undefined) throw new Error(`no committed score for ${file}`);
            const bytes = new Uint8Array(await readFile(join(CANDIDATES, file)));
            rows.push({
              arm,
              kind,
              style,
              subject,
              candidate,
              file,
              sha256: sha256(bytes),
              committed: { model: s.model, score: s.score, passed: s.passed },
              judged: {},
            });
          }
        }
      }
    }
  }
  return rows;
}

function routesFor(model: string): Routes {
  const provider = defaultRoutes.vision.provider;
  if (judgeOf(model) === "vision-model")
    return { ...defaultRoutes, vision: { ...defaultRoutes.vision, model } };
  return {
    ...defaultRoutes,
    // A failed call settles at this estimate; the most a measured style call cost was $0.0014
    // (heygen-decision-1).
    vision: { ...(provider !== undefined && { provider }), model, estimatedCostUsd: 0.002 },
  };
}

/** Writes results.json and the README, one write at a time while models run side by side. */
let writing = Promise.resolve();
function save(saved: Saved): Promise<void> {
  writing = writing.then(async () => {
    await mkdir(OUT_DIR, { recursive: true });
    const out = { ...saved, summary: summarize(saved) };
    await writeFile(RESULTS, `${JSON.stringify(out, null, 2)}\n`);
    await writeFile(README, readme(saved, out.summary));
  });
  return writing;
}

async function judgeAll(saved: Saved, models: string[]): Promise<void> {
  const baseURL = process.env["AI_GATEWAY_BASE_URL"];
  const rb = realBudget({
    providers: {
      "vercel-ai-gateway": {
        limit: { kind: "key-budget", usd: 1.5 },
        ...(baseURL !== undefined && baseURL !== "" && { baseURL }),
      },
    },
  });
  const gateway = rb.provider("vercel-ai-gateway");
  const anchors: LoadedReference[] = await Promise.all(
    ANCHORS.map((file, i) => loadReference(file, `anchor ${i + 1}`, SEED)),
  );
  // Every model asked as a decision model is one, whether or not the product lists it yet.
  const table: Record<string, DecisionModel> = { ...DECISION_MODELS };
  for (const m of models) if (judgeOf(m) === "decision-model") table[m] = DECISION_MODELS[m] ?? {};
  await rb.cleared("style decision bench", () =>
    Promise.all(
      models.map(async (model) => {
        const todo = saved.rows.filter((r) => r.judged[model] === undefined);
        console.log(`${model}: ${todo.length} of ${saved.rows.length} candidates to judge`);
        if (todo.length === 0) return;
        const cap = judgeOf(model) === "vision-model" ? CAP_USD.flash : CAP_USD.decision;
        const what = `style decision bench ${model}`;
        const { caller } = rb.caller(gateway, cap, what, routesFor(model));
        let refusedInARow = 0;
        for (const row of todo) {
          // An outage refuses every call, and each failed call settles at its estimate: a model
          // refused this many times running stops, its other candidates left for a rerun.
          if (refusedInARow >= REFUSALS_IN_A_ROW) {
            console.log(`${model}: stopped after ${REFUSALS_IN_A_ROW} refusals in a row`);
            return;
          }
          const first = !saved.rows.some((r) => r.judged[model] !== undefined);
          const member = await loadReference(row.file, "member", CANDIDATES);
          const started = performance.now();
          try {
            const j = await scoreStyle(caller, undefined, { member, anchors, peers: [] }, table);
            const latencyMs = Math.round(performance.now() - started);
            const record = caller.records.at(-1);
            const confidence = record?.decision?.confidence;
            row.judged[model] = {
              score: j.score,
              passed: j.score >= PASS_SCORE,
              reason: j.reason,
              requestId: record?.requestId ?? "",
              costUsd: record?.costUsd ?? 0,
              costSource: record?.costSource ?? "estimate",
              latencyMs,
              ...(confidence !== undefined && { confidence }),
              ...(j.probabilities !== undefined && { probabilities: j.probabilities }),
            };
            console.log(
              `${model} ${row.file}: ${j.score.toFixed(2)} (committed ${row.committed.score.toFixed(2)}, ${latencyMs} ms)`,
            );
            refusedInARow = 0;
          } catch (error) {
            const refused = {
              refused: error instanceof Error ? error.message : String(error),
              at: new Date().toISOString(),
            };
            console.log(`${model} ${row.file}: refused: ${refused.refused}`);
            if (first) {
              saved.method.dropped[model] = refused;
              await save(saved);
              return;
            }
            row.judged[model] = refused;
            refusedInARow++;
          }
          saved.method.models[model] = { judge: judgeOf(model), date: new Date().toISOString() };
          await save(saved);
        }
      }),
    ),
  );
}

interface Counts {
  passed: number;
  of: number;
}

const keyOf = (g: { arm: Arm; style: Style }) => `${g.arm}/${g.style}`;

/** The value at quantile `q` by nearest rank, or undefined for none. */
function quantile(values: number[], q: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

/** How many of `rows` a threshold puts on the committed side. */
const agreeAt = (rows: Array<{ score: number; passed: boolean }>, t: number) =>
  rows.filter((r) => r.score >= t === r.passed).length;

/**
 * The threshold with the most agreement on `rows`: each midpoint between neighbouring scores and
 * either end are tried; among ties, the one nearest the default pass score.
 */
function fitThreshold(rows: Array<{ score: number; passed: boolean }>): number {
  const scores = [...new Set(rows.map((r) => r.score))].sort((a, b) => a - b);
  const tries = [0, ...scores.slice(1).map((s, i) => (s + scores[i]!) / 2), 1.000001];
  let best = PASS_SCORE;
  let bestAgree = -1;
  for (const t of tries) {
    const a = agreeAt(rows, t);
    const nearer = Math.abs(t - PASS_SCORE) < Math.abs(best - PASS_SCORE);
    if (a > bestAgree || (a === bestAgree && nearer)) {
      best = t;
      bestAgree = a;
    }
  }
  return best;
}

/** Wilson's 95% interval of `k` of `n`. */
function wilson(k: number, n: number): [number, number] {
  if (n === 0) return [0, 1];
  const z = 1.96;
  const p = k / n;
  const centre = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

function summarizeModel(rows: Row[], model: string) {
  const judged = rows.flatMap((r) => {
    const j = r.judged[model];
    return isJudged(j) ? [{ row: r, j }] : [];
  });
  const refusals = rows.filter((r) => {
    const o = r.judged[model];
    return o !== undefined && !isJudged(o);
  }).length;
  const labelled = judged.map(({ row, j }) => ({
    score: j.score,
    passed: row.committed.passed,
    arm: row.arm,
  }));
  const latencies = judged.flatMap(({ j }) => (j.latencyMs === undefined ? [] : [j.latencyMs]));
  const agree = judged.filter(({ row, j }) => j.passed === row.committed.passed).length;
  const perGroup: Record<string, { agree: number; of: number }> = {};
  const passes: Record<string, Counts> = {};
  for (const g of GROUPS) {
    const of = judged.filter(({ row }) => row.arm === g.arm && row.style === g.style);
    perGroup[keyOf(g)] = {
      agree: of.filter(({ row, j }) => j.passed === row.committed.passed).length,
      of: of.length,
    };
    passes[keyOf(g)] = { passed: of.filter(({ j }) => j.passed).length, of: of.length };
  }
  const fitted = fitThreshold(labelled);
  const leaveOneOut = labelled.filter((x, i) => {
    const t = fitThreshold(labelled.filter((_, k) => k !== i));
    return x.score >= t === x.passed;
  }).length;
  const crossArm = (["default", "nano-banana-3"] as const).map((pickedOn) => {
    const on = labelled.filter((x) => x.arm === pickedOn);
    const off = labelled.filter((x) => x.arm !== pickedOn);
    const t = fitThreshold(on);
    return { pickedOn, threshold: t, agree: agreeAt(off, t), of: off.length };
  });
  return {
    model,
    judge: judgeOf(model),
    calls: judged.length,
    refusals,
    spendUsd: judged.reduce((a, { j }) => a + j.costUsd, 0),
    callsWithoutRequestId: judged.filter(({ j }) => j.requestId === "").length,
    latencyMs: { median: quantile(latencies, 0.5), p90: quantile(latencies, 0.9) },
    agreement: {
      agree,
      of: judged.length,
      interval: wilson(agree, judged.length),
      perGroup,
      meanAbsDifference: judged.length
        ? judged.reduce((a, { row, j }) => a + Math.abs(j.score - row.committed.score), 0) /
          judged.length
        : 0,
    },
    passes,
    threshold: {
      fitted,
      agreeAtFitted: agreeAt(labelled, fitted),
      leaveOneOut,
      leaveOneOutInterval: wilson(leaveOneOut, labelled.length),
      crossArm,
    },
  };
}

function summarize(saved: Saved) {
  const committedPasses: Record<string, Counts> = {};
  for (const g of GROUPS) {
    const of = saved.rows.filter((r) => r.arm === g.arm && r.style === g.style);
    committedPasses[keyOf(g)] = {
      passed: of.filter((r) => r.committed.passed).length,
      of: of.length,
    };
  }
  return {
    committedPasses,
    models: Object.keys(saved.method.models).map((m) => summarizeModel(saved.rows, m)),
    dropped: saved.method.dropped,
  };
}

type Summary = ReturnType<typeof summarize>;

const fixed = (n: number | undefined, d = 2) => (n === undefined ? "-" : n.toFixed(d));

function readme(saved: Saved, s: Summary): string {
  const frac = (c: Counts | { agree: number; of: number }) =>
    `${"agree" in c ? c.agree : c.passed}/${c.of}`;
  const short = (m: string) => `\`${m.split("/")[1] ?? m}\``;
  const keys = GROUPS.map(keyOf);
  const flash = s.models.find((m) => m.model === FLASH_MODEL);
  const decisions = s.models
    .filter((m) => m.judge === "decision-model")
    .sort((a, b) => b.agreement.agree - a.agreement.agree || a.spendUsd - b.spendUsd);
  const ordered = [...decisions, ...(flash ? [flash] : [])];
  const n = saved.rows.length;
  const interval = ([lo, hi]: [number, number]) =>
    `${Math.round(lo * 100)}–${Math.round(hi * 100)}%`;
  const lines = [
    "# Style check: decision models against the flash score",
    "",
    `The set audit's style check (\`scoreStyle\`) on the ${n} candidates #867 committed (bench/nano-banana-3/style-references/before-886), next to their committed \`${FLASH_MODEL}\` scores (bench/style-references/before-886). Image 1 is the candidate, then three held-out judge anchors; a candidate passes at ${PASS_SCORE}. Every model but flash is asked the Score question as a gateway decision model. Flash is asked again, as the committed judge was, to measure its spend and how often it agrees with itself.`,
    "",
    "Agreement is with flash's committed pass or fail, not with a person. Flash agrees with its own committed verdict only as often as its row shows, so no judge can be told from flash above that.",
    "",
    "Re-run with `node scripts/style-decision-bench.ts --model <id> [--model <id> ...] [--again] [--retry-refused] [--dry]`; it needs VERCEL_AI_GATEWAY_API_KEY and skips candidates already in results.json (`--again` judges them anew, `--retry-refused` only the refused ones). `--tables` rewrites this file from results.json without a call.",
    "",
    "## Each model",
    "",
    `Agreement at ${PASS_SCORE} with its 95% interval, then at the threshold fitted to these ${n} candidates (the most agreement, nearest ${PASS_SCORE} among ties), then that fit's leave-one-out estimate: each candidate judged at the threshold fitted to the other ${n - 1}. Latency is each call's wall time; spend is the gateway's reported cost.`,
    "",
    `| model | agree at ${PASS_SCORE} | 95% interval | mean abs diff | fitted threshold | agree there | leave-one-out | spend (USD) | calls | median ms | p90 ms | refused |`,
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...ordered.map(
      (m) =>
        `| ${short(m.model)} | ${frac(m.agreement)} | ${interval(m.agreement.interval)} | ${fixed(m.agreement.meanAbsDifference)} | ${fixed(m.threshold.fitted, 3)} | ${m.threshold.agreeAtFitted}/${m.agreement.of} | ${m.threshold.leaveOneOut}/${m.agreement.of} | ${m.spendUsd.toFixed(4)} | ${m.calls} | ${fixed(m.latencyMs.median, 0)} | ${fixed(m.latencyMs.p90, 0)} | ${m.refusals} |`,
    ),
    "",
    `A threshold fitted to ${n} candidates is fitted to their noise as much as to the model. The leave-one-out column is the honest estimate for a fitted threshold, and a 95% interval on ${n} candidates spans about 20 points. Each arm judged at the threshold fitted to the other:`,
    "",
    "| model | fitted on default | nano-banana-3 there | fitted on nano-banana-3 | default there |",
    "| --- | --- | --- | --- | --- |",
    ...decisions.map((m) => {
      const [a, b] = m.threshold.crossArm;
      return `| ${short(m.model)} | ${fixed(a?.threshold, 3)} | ${a?.agree}/${a?.of} | ${fixed(b?.threshold, 3)} | ${b?.agree}/${b?.of} |`;
    }),
    "",
    ...(Object.keys(s.dropped).length === 0
      ? []
      : [
          "## Dropped after one call",
          "",
          ...Object.entries(s.dropped).map(([m, r]) => `- \`${m}\`: ${r.refused}`),
          "",
        ]),
    "## Agreement with the committed pass or fail, by arm and style",
    "",
    `| model | ${keys.join(" | ")} |`,
    `| --- | ${keys.map(() => "---").join(" | ")} |`,
    ...ordered.map(
      (m) =>
        `| ${short(m.model)} | ${keys.map((k) => frac(m.agreement.perGroup[k]!)).join(" | ")} |`,
    ),
    "",
    "## Pass counts",
    "",
    `| model | ${keys.join(" | ")} |`,
    `| --- | ${keys.map(() => "---").join(" | ")} |`,
    `| committed flash | ${keys.map((k) => frac(s.committedPasses[k]!)).join(" | ")} |`,
    ...ordered.map(
      (m) => `| ${short(m.model)} | ${keys.map((k) => frac(m.passes[k]!)).join(" | ")} |`,
    ),
    "",
    "## Candidates",
    "",
    "Each model's score; `x` is a refused call.",
    "",
    `| file | committed | ${ordered.map((m) => short(m.model)).join(" | ")} |`,
    `| --- | --- | ${ordered.map(() => "---").join(" | ")} |`,
    ...saved.rows.map((r) => {
      const cells = ordered.map((m) => {
        const o = r.judged[m.model];
        return o === undefined ? "-" : isJudged(o) ? fixed(o.score) : "x";
      });
      return `| ${r.file} | ${fixed(r.committed.score)} | ${cells.join(" | ")} |`;
    }),
    "",
  ];
  return lines.join("\n");
}

function modelsOf(args: string[]): string[] {
  const models = args.flatMap((a, i) => (a === "--model" && args[i + 1] ? [args[i + 1]!] : []));
  if (models.length === 0) {
    console.error(
      "usage: node scripts/style-decision-bench.ts --model <id> [--model <id> ...] [--again] [--retry-refused] [--dry] | --tables",
    );
    process.exit(2);
  }
  return [...new Set(models)];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--tables")) {
    await save(await readJson<Saved>(RESULTS));
    console.log(`tables written to ${README}`);
    return;
  }
  const models = modelsOf(args);
  requireFetched(CANDIDATES, SEED);
  const committed = await Promise.all(
    ARMS.map(async (a) => ({
      arm: a.arm,
      results: await readJson<CommittedResults>(join(ROOT, a.committed)),
    })),
  );
  const anchors = await anchorHashes(committed);
  const rows = await candidateRows(committed);
  const saved: Saved = {
    method: {
      committedJudge: FLASH_MODEL,
      passScore: PASS_SCORE,
      anchors,
      levels: [...STYLE_LEVELS],
      models: {},
      dropped: {},
    },
    rows,
  };
  if (existsSync(RESULTS)) {
    const old = await readJson<Saved>(RESULTS);
    saved.method.models = old.method.models;
    saved.method.dropped = old.method.dropped;
    for (const row of rows) {
      const was = old.rows.find((r) => r.file === row.file && r.sha256 === row.sha256);
      if (was !== undefined) row.judged = was.judged;
    }
  }
  if (args.includes("--again"))
    for (const m of models) {
      for (const row of rows) delete row.judged[m];
      delete saved.method.models[m];
    }
  // A refusal the network caused (an outage, a dropped connection) is judged again.
  if (args.includes("--retry-refused"))
    for (const m of models)
      for (const row of rows) if (!isJudged(row.judged[m])) delete row.judged[m];
  for (const m of models) delete saved.method.dropped[m];
  if (args.includes("--dry")) {
    console.log(
      `anchors ok: ${anchors.map((a) => `${a.file} ${a.sha256.slice(0, 12)}`).join(", ")}`,
    );
    console.log(`${rows.length} candidates, hashes read`);
    for (const m of models) {
      const left = rows.filter((r) => r.judged[m] === undefined).length;
      const cap = judgeOf(m) === "vision-model" ? CAP_USD.flash : CAP_USD.decision;
      console.log(
        `would judge ${left} candidates with ${m} as a ${judgeOf(m)} (cap ${cap} USD); no call made`,
      );
    }
    return;
  }
  await judgeAll(saved, models);
  await save(saved);
  const s = summarize(saved);
  for (const m of s.models)
    console.log(
      `${m.model}: ${m.agreement.agree}/${m.agreement.of} at ${PASS_SCORE}, $${m.spendUsd.toFixed(4)}, median ${fixed(m.latencyMs.median, 0)} ms, ${m.refusals} refused`,
    );
  for (const [m, r] of Object.entries(s.dropped)) console.log(`${m}: dropped: ${r.refused}`);
}

await main();
