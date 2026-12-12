/**
 * The live measure of the style check's decision-model judge (#871): the 64 candidates #867
 * committed (bench/nano-banana-3/style-references/before-886, 32 on each image arm), judged by the set audit's
 * own `scoreStyle` (src/commands/audit.ts) on the decision model `google/gemini-decision-1`, next to
 * the `google/gemini-3-flash` scores committed in bench/style-references/before-886. Neutral and synthetic: the
 * made-up linocut look, generic subjects, nothing from any game. Image 1 is the candidate, then the
 * three held-out judge anchors; no bible, no peers, as the committed scores were made.
 *
 * - `node scripts/style-decision-bench.ts [--judge decision|flash|both] [--dry]` judges every
 *   candidate once per judge and writes bench/style-decision/results.json and README.md. A candidate
 *   that already has a result for a judge is skipped, so a rerun pays only for what is missing.
 *   `flash` re-judges only to record its spend; the committed results hold none.
 * - `--dry` checks the inputs and anchor hashes and prints the plan, making no call.
 * - `--tables` regenerates the summary and README from results.json, making no call.
 *
 * Needs VERCEL_AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint the provider is
 * pointed at (a relay). The real checks' ledger (`ASSETGROVE_REAL_LEDGER`) counts every call.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { STYLE_LEVELS, scoreStyle } from "../src/commands/audit.ts";
import { loadReference, sha256 } from "../src/request.ts";
import { defaultRoutes } from "../src/routes.ts";
import type { Routes } from "../src/routes.ts";
import type { LoadedReference } from "../src/types.ts";
import { realBudget } from "../test/real/budget.ts";
import { requireFetched } from "./lfs-fetched.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CANDIDATES = join(ROOT, "bench/nano-banana-3/style-references/before-886");
requireFetched(CANDIDATES);
const ANCHORS = ["art-3.png", "art-5.png", "art-6.png"];
const OUT_DIR = join(ROOT, "bench/style-decision");
const RESULTS = join(OUT_DIR, "results.json");
const README = join(OUT_DIR, "README.md");
const PASS_SCORE = 0.7;
const DECISION_MODEL = "google/gemini-decision-1";
const FLASH_MODEL = "google/gemini-3-flash";
/** Each judge's cap: far above its expected spend, well under the run cap shared by both. */
const CAP_USD = { decision: 0.3, flash: 0.5 } as const;

type Judge = "decision" | "flash";
type Arm = "default" | "nano-banana-3";
type Style = "with" | "without";

const ARMS: Array<{ arm: Arm; committed: string }> = [
  { arm: "default", committed: "bench/style-references/before-886/results.json" },
  {
    arm: "nano-banana-3",
    committed: "bench/style-references/before-886/results-google-gemini-nano-banana-3.json",
  },
];
const KINDS = { character: ["gardener", "owl"], prop: ["lantern", "bucket"] } as const;

interface Judged {
  score: number;
  passed: boolean;
  reason: string;
  requestId: string;
  costUsd: number;
  costSource: string;
  probabilities?: Record<string, number>;
}
interface Row {
  arm: Arm;
  kind: "character" | "prop";
  style: Style;
  subject: string;
  candidate: string;
  file: string;
  sha256: string;
  committed: { model: string; score: number; passed: boolean };
  flash?: Judged;
  decision?: Judged;
}
interface Anchor {
  file: string;
  sha256: string;
}

interface CommittedResults {
  method: { art: Array<{ file: string; sha256: string; use: string }> };
  [kind: string]: unknown;
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

/** The judge anchors' hashes, which both committed results must agree on with the files on disk. */
async function anchorHashes(committed: Array<{ arm: Arm; results: CommittedResults }>) {
  const anchors: Anchor[] = [];
  for (const file of ANCHORS) {
    const bytes = new Uint8Array(await readFile(join(CANDIDATES, "seed", file)));
    const hash = sha256(bytes);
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
            });
          }
        }
      }
    }
  }
  return rows;
}

function budgetFor() {
  const baseURL = process.env["AI_GATEWAY_BASE_URL"];
  return realBudget({
    providers: {
      "vercel-ai-gateway": {
        limit: { kind: "key-budget", usd: CAP_USD.decision + CAP_USD.flash },
        ...(baseURL !== undefined && baseURL !== "" && { baseURL }),
      },
    },
  });
}

function routesFor(judge: Judge): Routes {
  const provider = defaultRoutes.vision.provider;
  if (judge === "flash") return { ...defaultRoutes, vision: { ...defaultRoutes.vision } };
  return {
    ...defaultRoutes,
    vision: {
      ...(provider !== undefined && { provider }),
      model: DECISION_MODEL,
      estimatedCostUsd: 0.005,
    },
  };
}

function withoutRequestId(j: Judged): boolean {
  return j.requestId === "";
}

async function judgeAll(rows: Row[], judges: Judge[], anchors: Anchor[]): Promise<void> {
  const rb = budgetFor();
  const gateway = rb.provider("vercel-ai-gateway");
  const refs: LoadedReference[] = await Promise.all(
    anchors.map((a, i) => loadReference(join("seed", a.file), `anchor ${i + 1}`, CANDIDATES)),
  );
  for (const judge of judges) {
    const todo = rows.filter((r) => r[judge] === undefined);
    console.log(`${judge}: ${todo.length} of ${rows.length} candidates to judge`);
    if (todo.length === 0) continue;
    const what = `style decision bench ${judge}`;
    const { caller } = rb.caller(gateway, CAP_USD[judge], what, routesFor(judge));
    await rb.cleared(what, async () => {
      for (const row of todo) {
        const member = await loadReference(row.file, "member", CANDIDATES);
        const j = await scoreStyle(caller, undefined, { member, anchors: refs, peers: [] });
        const record = caller.records.at(-1);
        row[judge] = {
          score: j.score,
          passed: j.score >= PASS_SCORE,
          reason: j.reason,
          requestId: record?.requestId ?? "",
          costUsd: record?.costUsd ?? 0,
          costSource: record?.costSource ?? "estimate",
          ...(j.probabilities !== undefined && { probabilities: j.probabilities }),
        };
        await save(rows, anchors);
        console.log(
          `${judge} ${row.file}: ${j.score.toFixed(2)} (committed ${row.committed.score.toFixed(2)})`,
        );
      }
    });
  }
}

interface Counts {
  passed: number;
  of: number;
}

function summarize(rows: Row[]) {
  const groups = (["default", "nano-banana-3"] as const).flatMap((arm) =>
    (["without", "with"] as const).map((style) => ({ arm, style })),
  );
  const keyOf = (g: { arm: Arm; style: Style }) => `${g.arm}/${g.style}`;
  const spend = (judge: Judge) => {
    const done = rows.flatMap((r) => (r[judge] === undefined ? [] : [r[judge]!]));
    return {
      calls: done.length,
      spendUsd: done.reduce((a, j) => a + j.costUsd, 0),
      callsWithoutRequestId: done.filter(withoutRequestId).length,
    };
  };
  const passes = (pick: (r: Row) => boolean | undefined) => {
    const out: Record<string, Counts> = {};
    for (const g of groups) {
      const of = rows.filter(
        (r) => r.arm === g.arm && r.style === g.style && pick(r) !== undefined,
      );
      out[keyOf(g)] = { passed: of.filter((r) => pick(r)).length, of: of.length };
    }
    return out;
  };
  const agreement = (judge: Judge) => {
    const judged = rows.filter((r) => r[judge] !== undefined);
    const agree = (r: Row) => r[judge]!.passed === r.committed.passed;
    const perGroup: Record<string, { agree: number; of: number }> = {};
    for (const g of groups) {
      const of = judged.filter((r) => r.arm === g.arm && r.style === g.style);
      perGroup[keyOf(g)] = { agree: of.filter(agree).length, of: of.length };
    }
    return {
      agree: judged.filter(agree).length,
      of: judged.length,
      perGroup,
      meanAbsDifference: judged.length
        ? judged.reduce((a, r) => a + Math.abs(r[judge]!.score - r.committed.score), 0) /
          judged.length
        : 0,
    };
  };
  return {
    spend: { decision: spend("decision"), flash: spend("flash") },
    passes: {
      committed: passes((r) => r.committed.passed),
      flash: passes((r) => r.flash?.passed),
      decision: passes((r) => r.decision?.passed),
    },
    agreementWithCommitted: { decision: agreement("decision"), flash: agreement("flash") },
    disagreements: rows
      .filter((r) => r.decision !== undefined && r.decision.passed !== r.committed.passed)
      .map((r) => ({
        file: r.file,
        committedScore: r.committed.score,
        decisionScore: r.decision!.score,
        probabilities: r.decision!.probabilities,
      })),
  };
}

type Summary = ReturnType<typeof summarize>;

function readme(rows: Row[], s: Summary): string {
  const f = (n: number) => n.toFixed(2);
  const frac = (c: Counts | { agree: number; of: number }) =>
    `${"agree" in c ? c.agree : c.passed}/${c.of}`;
  const keys = Object.keys(s.passes.committed);
  const lines = [
    "# Style check: decision model against the flash score",
    "",
    `The set audit's style check judged by \`${DECISION_MODEL}\` on the 64 candidates #867 committed (bench/nano-banana-3/style-references/before-886), next to their committed \`${FLASH_MODEL}\` scores (bench/style-references/before-886). Image 1 is the candidate, then three held-out judge anchors; a candidate passes at ${PASS_SCORE}. The flash score is judged again only to measure its spend.`,
    "",
    "Re-run with `node scripts/style-decision-bench.ts [--judge decision|flash|both] [--dry]`; it needs VERCEL_AI_GATEWAY_API_KEY and skips candidates already in results.json. `--tables` rewrites this file from results.json without a call.",
    "",
    "## Pass counts",
    "",
    "| arm / style | committed flash | flash again | decision |",
    "| --- | --- | --- | --- |",
    ...keys.map(
      (k) =>
        `| ${k} | ${frac(s.passes.committed[k]!)} | ${frac(s.passes.flash[k]!)} | ${frac(s.passes.decision[k]!)} |`,
    ),
    "",
    "## Agreement with the committed pass or fail",
    "",
    "| arm / style | decision | flash again |",
    "| --- | --- | --- |",
    ...keys.map(
      (k) =>
        `| ${k} | ${frac(s.agreementWithCommitted.decision.perGroup[k]!)} | ${frac(s.agreementWithCommitted.flash.perGroup[k]!)} |`,
    ),
    `| all | ${s.agreementWithCommitted.decision.agree}/${s.agreementWithCommitted.decision.of} | ${s.agreementWithCommitted.flash.agree}/${s.agreementWithCommitted.flash.of} |`,
    "",
    `Mean absolute score difference from the committed score: decision ${f(s.agreementWithCommitted.decision.meanAbsDifference)}, flash again ${f(s.agreementWithCommitted.flash.meanAbsDifference)}.`,
    "",
    "## Spend",
    "",
    "| judge | calls | spend (USD) | calls without request ID |",
    "| --- | --- | --- | --- |",
    ...(["decision", "flash"] as const).map(
      (j) =>
        `| ${j} | ${s.spend[j].calls} | ${s.spend[j].spendUsd.toFixed(4)} | ${s.spend[j].callsWithoutRequestId} |`,
    ),
    "",
    "## Disagreements",
    "",
    "The decision model's pass or fail against the committed one.",
    "",
    ...(s.disagreements.length === 0
      ? ["None."]
      : s.disagreements.map(
          (d) =>
            `- ${d.file}: committed ${f(d.committedScore)}, decision ${f(d.decisionScore)}, level probabilities ${Object.entries(
              d.probabilities ?? {},
            )
              .map(([level, p]) => `${level}: ${p.toFixed(2)}`)
              .join(", ")}`,
        )),
    "",
    "## Candidates",
    "",
    "| file | committed flash | decision | agree |",
    "| --- | --- | --- | --- |",
    ...rows.map(
      (r) =>
        `| ${r.file} | ${f(r.committed.score)} | ${r.decision ? f(r.decision.score) : "-"} | ${r.decision ? (r.decision.passed === r.committed.passed ? "yes" : "no") : "-"} |`,
    ),
    "",
  ];
  return lines.join("\n");
}

async function save(rows: Row[], anchors: Anchor[]): Promise<void> {
  const out = {
    method: {
      judges: { decision: DECISION_MODEL, flash: FLASH_MODEL },
      committedJudge: FLASH_MODEL,
      passScore: PASS_SCORE,
      anchors,
      levels: [...STYLE_LEVELS],
      date: new Date().toISOString(),
    },
    rows,
    summary: summarize(rows),
  };
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(RESULTS, `${JSON.stringify(out, null, 2)}\n`);
  await writeFile(README, readme(rows, out.summary));
}

function judgesOf(args: string[]): Judge[] {
  const i = args.indexOf("--judge");
  const v = i >= 0 ? args[i + 1] : "both";
  if (v === "decision" || v === "flash") return [v];
  if (v === "both") return ["decision", "flash"];
  console.error(
    "usage: node scripts/style-decision-bench.ts [--judge decision|flash|both] [--dry] | --tables",
  );
  process.exit(2);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--tables")) {
    const saved = await readJson<{ method: { anchors: Anchor[] }; rows: Row[] }>(RESULTS);
    await save(saved.rows, saved.method.anchors);
    console.log(`tables written to ${README}`);
    return;
  }
  const judges = judgesOf(args);
  const committed = await Promise.all(
    ARMS.map(async (a) => ({
      arm: a.arm,
      results: await readJson<CommittedResults>(join(ROOT, a.committed)),
    })),
  );
  const anchors = await anchorHashes(committed);
  const rows = await candidateRows(committed);
  if (existsSync(RESULTS)) {
    const saved = await readJson<{ rows: Row[] }>(RESULTS);
    for (const row of rows) {
      const old = saved.rows.find((r) => r.file === row.file && r.sha256 === row.sha256);
      if (old?.flash !== undefined) row.flash = old.flash;
      if (old?.decision !== undefined) row.decision = old.decision;
    }
  }
  if (args.includes("--dry")) {
    console.log(
      `anchors ok: ${anchors.map((a) => `${a.file} ${a.sha256.slice(0, 12)}`).join(", ")}`,
    );
    console.log(`${rows.length} candidates, hashes read`);
    for (const judge of judges) {
      const left = rows.filter((r) => r[judge] === undefined).length;
      const model = routesFor(judge).vision.model;
      console.log(
        `would judge ${left} candidates with ${model} (cap ${CAP_USD[judge]} USD); no call made`,
      );
    }
    return;
  }
  await judgeAll(rows, judges, anchors);
  await save(rows, anchors);
  const s = summarize(rows);
  console.log(JSON.stringify({ spend: s.spend, agreement: s.agreementWithCommitted }, null, 2));
}

await main();
