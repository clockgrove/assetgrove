/**
 * The live measure of style references (#822): does sending the game's own approved art with each
 * still raise the style check's pass rate? Neutral and synthetic throughout: a made-up look, generic
 * subjects, nothing from any game. Steps, each paid one through the product's spend controls
 * (test/real/budget.ts), each its own process:
 *
 * - `node scripts/style-references-bench.ts seed` makes the sample game's "approved art": one image of
 *   six small objects in the look, cut into six cells (three are the style references, three are
 *   held out as the judge's anchors), and one plain grey clay render per subject as the subject's
 *   own reference, deliberately in another style.
 * - `node scripts/style-references-bench.ts measure <character|prop>` stages `CANDIDATES` stills per
 *   subject of that kind through the product's stage loop (src/loop.ts) twice, without and with
 *   style references chosen by `chooseStyleReferences`, and scores every candidate made with the set
 *   audit's style check (src/commands/audit.ts: the vision model scores image 1's style against the
 *   held-out anchors from 0 to 1). A candidate passes at `PASS_SCORE` or above, fixed before the
 *   first measure. Results are merged into bench/style-references/results.json.
 * - `measure <character|prop> --model <id>` (#864) stages the stills on that model instead of the
 *   `still` route's default (scripts/sample-model.ts), from the same `seed` art, and merges into
 *   `results-<model as a slug>.json` beside it. Each score records its model, and each arm the
 *   stage runs' spend and wall-clock time.
 *
 * - `--subjects <id,id>` stages only those subjects of the kind (the bible still lists them all);
 *   `--results <path>` merges into that file instead; `--keep <dir>` copies every counted candidate
 *   (`<kind>-<arm>-<subject>-c<n>.png`) and each run's contact sheet (`...-contact.png`) there.
 *   Each arm's summary has a `perSubject` count, printed one line per subject at the end.
 *
 * The images stay in the work directory (`--work <dir>`, default `<tmpdir>/assetgrove-style-references`);
 * only their hashes and the scores are committed.
 *
 * Needs VERCEL_AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint the provider is
 * pointed at (a relay). The real checks' ledger (`ASSETGROVE_REAL_LEDGER`) counts every call.
 */
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseStyleAnswer, stylePrompt } from "../src/commands/audit.ts";
import { stillGenerator } from "../src/generators/image.ts";
import { decodeImage, encodePng } from "../src/image/raster.ts";
import { resampleTo } from "../src/image/resample.ts";
import { stage } from "../src/loop.ts";
import { loadReference, sha256 } from "../src/request.ts";
import { defaultRoutes, GATEWAY_MODEL_ROUTES } from "../src/routes.ts";
import type { Routes } from "../src/routes.ts";
import { chooseStyleReferences } from "../src/style-references.ts";
import { sampleProfile } from "../src/testing/samples.ts";
import type { AssetSpec, LoadedReference, StyleBible } from "../src/types.ts";
import { realBudget } from "../test/real/budget.ts";
import { armRoutes, armSuffix, takeModel } from "./sample-model.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { model: MODEL, args: ARGS0 } = takeModel(process.argv.slice(2));
const OPTIONS = ["--work", "--keep", "--subjects", "--results"];
const { values: OPTION, args: ARGS } = takeOptions(ARGS0);
const RESULTS =
  OPTION["--results"] ?? join(ROOT, `bench/style-references/results${armSuffix(MODEL)}.json`);
const CANDIDATES = 4;
const PASS_SCORE = 0.7;
/** Gateway key-budget: Nano Banana 3's still is forecast near $0.53 a call (#869), 4 candidates x 12 stages. */
const BUDGET_USD = 12;
/** One stage's cap: 4 candidates at that forecast, with headroom. */
const STAGE_CAP_USD = 3.5;
/** gpt-image-2's cost per 1024 px image is about $0.024 (#638); reserve a little above it. */
const IMAGE_ESTIMATE_USD = 0.06;
const CELL = 512;

/** The sample game's look, as a bible's axes would state it. */
const LOOK =
  "a chunky linocut print look: thick dark carved outlines, flat fills in rust orange, deep teal and cream, visible carving marks, no gradients";
const NOTES = [
  "rendering: flat-cartoon",
  "outline: bold",
  "shading: flat",
  "texture: carved print texture",
  "lighting: none, flat",
  "audience: all-ages",
];
const PALETTE = ["#2b2a33", "#c2562b", "#1f6f6b", "#f1e6cf", "#e2a54a"];
const ART_OBJECTS = [
  "a round clay pot",
  "a small wooden stool",
  "a leafy potted plant",
  "a little round robot",
  "a teapot",
  "a hooded traveller",
];
/** The first three cells steer generation; the other three only judge it. */
const STYLE_CELLS = [0, 1, 3];
const JUDGE_CELLS = [2, 4, 5];

const SUBJECTS: Record<"character" | "prop", Array<{ id: string; description: string }>> = {
  character: [
    { id: "gardener", description: "a short gardener with a wide straw hat and a watering can" },
    { id: "owl", description: "a plump owl with big round eyes standing upright" },
  ],
  prop: [
    { id: "lantern", description: "a small hanging lantern with a metal frame" },
    { id: "bucket", description: "a wooden bucket with a rope handle" },
    { id: "bottle", description: "a tall glass bottle with a cork stopper" },
    { id: "anvil", description: "a heavy iron anvil on a wooden block" },
  ],
};

/** Splits the value-taking options out of `argv`, leaving the positional words. */
function takeOptions(argv: readonly string[]): {
  values: Record<string, string | undefined>;
  args: string[];
} {
  const values: Record<string, string | undefined> = {};
  const args: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]!;
    if (OPTIONS.includes(word) && argv[i + 1] !== undefined) values[word] = argv[++i];
    else args.push(word);
  }
  return { values, args };
}

function workDir(): string {
  return OPTION["--work"] ?? join(tmpdir(), "assetgrove-style-references");
}

function budgetFor() {
  const baseURL = process.env["AI_GATEWAY_BASE_URL"];
  return realBudget({
    providers: {
      "vercel-ai-gateway": {
        limit: { kind: "key-budget", usd: BUDGET_USD },
        ...(baseURL !== undefined && baseURL !== "" && { baseURL }),
      },
    },
  });
}

const baseRoutes: Routes = {
  ...defaultRoutes,
  still: { ...GATEWAY_MODEL_ROUTES["openai/gpt-image-2"]!, estimatedCostUsd: IMAGE_ESTIMATE_USD },
};

function png(bytes: Uint8Array, role: string, path: string): LoadedReference {
  return { role, path, mediaType: "image/png", bytes, sha256: sha256(bytes) };
}

async function seed(): Promise<void> {
  const dir = workDir();
  await mkdir(dir, { recursive: true });
  const rb = budgetFor();
  const gateway = rb.provider("vercel-ai-gateway");
  const subjects = [...SUBJECTS.character, ...SUBJECTS.prop];
  const sheetRoutes: Routes = { ...baseRoutes, still: { ...baseRoutes.still, size: "1536x1024" } };
  const { caller } = rb.caller(
    gateway,
    (1 + subjects.length) * IMAGE_ESTIMATE_USD * 1.5,
    "style references sample",
    sheetRoutes,
  );
  await rb.cleared("style references sample", async () => {
    if (!existsSync(join(dir, "art-6.png"))) {
      const sheet = await caller.image(
        "still",
        `Six separate small game sprites on a plain white background, in a 3 by 2 grid with wide white gaps, each centred in its cell: ${ART_OBJECTS.join("; ")}. All six in one consistent art style: ${LOOK}. No text, no borders, no grid lines.`,
        [],
      );
      const raster = decodeImage(sheet.bytes);
      const cw = raster.width / 3;
      const ch = raster.height / 2;
      for (let i = 0; i < 6; i++) {
        const scale = CELL / Math.min(cw, ch);
        const x = (i % 3) * cw + (cw - Math.min(cw, ch)) / 2;
        const y = Math.floor(i / 3) * ch + (ch - Math.min(cw, ch)) / 2;
        const cell = resampleTo(
          raster,
          scale,
          { x: -x * scale, y: -y * scale },
          { width: CELL, height: CELL },
          "antialiased",
        );
        await writeFile(join(dir, `art-${i + 1}.png`), encodePng(cell));
      }
    }
    for (const subject of subjects) {
      const file = join(dir, `${subject.id}-clay.png`);
      if (existsSync(file)) continue;
      const image = await caller.image(
        "still",
        `A plain untextured light grey clay 3D render of ${subject.description}, front three-quarter view, on a plain white background, soft studio light. No colour, no outlines, no texture.`,
        [],
      );
      await writeFile(file, encodePng(decodeImage(image.bytes)));
    }
  });
  console.log(`sample written to ${dir}`);
}

function bibleOf(withStyle: boolean, subjects: Array<{ id: string; description: string }>) {
  const bible: StyleBible = {
    version: "1",
    referenceLicense: "CC0-1.0",
    palette: PALETTE,
    references: subjects.map((s) => ({
      path: `${s.id}-clay.png`,
      role: "subject reference",
      subject: s.id,
    })),
    perspective: `${subjects[0]!.id}-clay.png`,
    perspectiveDescription: "a front three-quarter view at eye level",
    subjects: Object.fromEntries(
      subjects.map((s) => [
        s.id,
        { description: s.description, kind: SUBJECTS.character.includes(s) ? "character" : "prop" },
      ]),
    ) as StyleBible["subjects"],
    notes: NOTES,
    ...(withStyle && {
      styleReferences: STYLE_CELLS.map((i) => ({
        source: "anchor" as const,
        ref: `art-${i + 1}.png`,
        rights: "own" as const,
      })),
    }),
  };
  return bible;
}

interface Score {
  subject: string;
  /** The image model the candidate was made on. */
  model: string;
  candidate: string;
  score: number;
  passed: boolean;
}

async function measure(kind: "character" | "prop"): Promise<void> {
  const dir = workDir();
  const all = SUBJECTS[kind];
  const only = OPTION["--subjects"]?.split(",");
  const unknown = only?.find((id) => !all.some((s) => s.id === id));
  if (unknown !== undefined) {
    console.error(`unknown ${kind} subject: ${unknown}`);
    process.exit(2);
  }
  const subjects = only ? all.filter((s) => only.includes(s.id)) : all;
  const results = existsSync(RESULTS)
    ? (JSON.parse(await readFile(RESULTS, "utf8")) as Record<string, unknown>)
    : {};
  // A `--subjects` run keeps the kind's other subjects from the results it merges into, so one
  // kind can be measured in parts that each fit the real checks' run cap.
  type Prior = { subjects: string[]; styleSent: Record<string, string[]> } & Record<
    string,
    { scores: Score[]; stageUsd: number; ms: number; perSubject?: Record<string, Partial<Spent>> }
  >;
  const prior = only ? (results[kind] as Prior | undefined) : undefined;
  // Refused before any spend: a re-run subject's earlier spend and time must be known to replace.
  for (const arm of ["without", "with"])
    for (const s of subjects) {
      const share = prior?.[arm]?.perSubject?.[s.id];
      if (
        prior?.[arm] &&
        prior.subjects.includes(s.id) &&
        (share?.stageUsd === undefined || share.ms === undefined)
      ) {
        console.error(
          `${kind} ${arm} ${s.id}: ${RESULTS} has no per-subject spend for a subject run again; measure the kind's every subject in this run`,
        );
        process.exit(2);
      }
    }
  const keep = OPTION["--keep"];
  if (keep) await mkdir(keep, { recursive: true });
  const rb = budgetFor();
  const gateway = rb.provider("vercel-ai-gateway");
  const routes = armRoutes(MODEL, ["still"], baseRoutes);
  const judges = await Promise.all(
    JUDGE_CELLS.map((i) => loadReference(`art-${i + 1}.png`, `anchor ${i + 1}`, dir)),
  );
  const profile = sampleProfile({ frames: { width: 256, height: 256, maxEdge: 512 } });
  const arms: Record<string, Score[]> = {};
  const styleSent: Record<string, string[]> = {};
  /** Each arm's stage runs: what they spent and their wall-clock time, in all and per subject. */
  type Spent = { stageUsd: number; ms: number };
  const spent: Record<string, Spent> = {};
  const spentBy: Record<string, Record<string, Spent>> = {};
  /** `arm/subject` of each stage that made nothing: its earlier scores are kept, none merged. */
  const empty = new Set<string>();
  for (const withStyle of [false, true]) {
    const arm = withStyle ? "with" : "without";
    arms[arm] = [];
    spent[arm] = { stageUsd: 0, ms: 0 };
    spentBy[arm] = {};
    for (const subject of subjects) {
      const bible = bibleOf(withStyle, all);
      const spec: AssetSpec = { kind: "still", assetId: subject.id, subject: subject.id };
      const choice = await chooseStyleReferences({
        bible,
        bibleDir: dir,
        spec,
        operations: ["still"],
        routes,
        stateDir: rb.settings.stateDir,
      });
      styleSent[`${arm}/${subject.id}`] = choice.references.map((r) => r.path);
      const what = `style references ${kind} ${arm} ${subject.id}`;
      const started = performance.now();
      const { run, runDir } = await rb.cleared(what, () =>
        stage({
          spec,
          specDir: dir,
          bible,
          bibleDir: dir,
          profile,
          routes,
          provider: gateway.provider,
          providerName: gateway.id,
          ledger: rb.ledger,
          generators: [stillGenerator],
          runsDir: join(dir, "runs"),
          runId: `${kind}-${arm}-${subject.id}-${Date.now()}`,
          candidates: CANDIDATES,
          capUsd: STAGE_CAP_USD,
          stateDir: rb.settings.stateDir,
          ...(choice.references.length > 0 && {
            styleReferences: { operations: ["still"], references: choice.references },
          }),
          log: (line) => console.log(line),
        }),
      );
      const ms = Math.round(performance.now() - started);
      spent[arm]!.stageUsd += run.spentUsd;
      spent[arm]!.ms += ms;
      const made = [
        ...run.candidates.map((c) => ({ n: c.id, file: c.file })),
        ...(run.rejections ?? [])
          .filter((r) => r.file !== undefined)
          .map((r) => ({ n: r.id ?? String(r.candidate), file: r.file! })),
      ];
      // A stage that made nothing (a refused provider) is not merged as 0 of 0; the subjects
      // already judged are still written, and the run fails after.
      if (made.length === 0) {
        console.error(`${what}: the stage made no candidate`);
        empty.add(`${arm}/${subject.id}`);
        continue;
      }
      spentBy[arm]![subject.id] = { stageUsd: run.spentUsd, ms };
      if (keep) {
        const stem = `${kind}-${arm}-${subject.id}`;
        for (const m of made)
          await copyFile(join(runDir, m.file), join(keep, `${stem}-c${m.n.replace(/^c/, "")}.png`));
        if (run.contactSheet !== undefined)
          await copyFile(join(runDir, run.contactSheet), join(keep, `${stem}-contact.png`));
      }
      const { caller } = rb.caller(gateway, made.length * 0.03, `${what} judge`, routes);
      await rb.cleared(`${what} judge`, async () => {
        for (const m of made) {
          const bytes = new Uint8Array(await readFile(join(runDir, m.file)));
          const answer = await caller.vision("vision", stylePrompt(undefined, judges.length, 0), [
            png(bytes, "member", m.file),
            ...judges,
          ]);
          const { score } = parseStyleAnswer(answer);
          arms[arm]!.push({
            subject: subject.id,
            model: routes.still.model,
            candidate: m.n,
            score,
            passed: score >= PASS_SCORE,
          });
          console.log(`${kind} ${arm} ${subject.id} #${m.n}: ${score.toFixed(2)}`);
        }
      });
    }
  }
  const ran = new Set(subjects.map((s) => s.id));
  for (const arm of Object.keys(arms)) {
    const before = prior?.[arm];
    if (before === undefined) continue;
    const rerun = (id: string) => ran.has(id) && !empty.has(`${arm}/${id}`);
    arms[arm] = [...before.scores.filter((x) => !rerun(x.subject)), ...arms[arm]!];
    // A re-run subject's earlier spend and time are replaced, not added to (#886 review).
    let { stageUsd, ms } = before;
    for (const id of prior!.subjects) {
      const share = before.perSubject?.[id];
      const known = share?.stageUsd !== undefined && share.ms !== undefined;
      if (rerun(id)) {
        stageUsd -= share!.stageUsd!;
        ms -= share!.ms!;
      } else if (known) spentBy[arm]![id] = { stageUsd: share.stageUsd!, ms: share.ms! };
    }
    spent[arm]!.stageUsd += stageUsd;
    spent[arm]!.ms += ms;
  }
  for (const [key, sent] of Object.entries(prior?.styleSent ?? {}))
    if (!ran.has(key.split("/")[1]!)) styleSent[key] = sent;
  const tally = (scores: Score[]) => ({
    candidates: scores.length,
    passed: scores.filter((s) => s.passed).length,
    meanScore: scores.length ? scores.reduce((a, s) => a + s.score, 0) / scores.length : 0,
  });
  const summary = Object.fromEntries(
    Object.entries(arms).map(([arm, scores]) => [
      arm,
      {
        ...tally(scores),
        passRate: scores.length ? scores.filter((s) => s.passed).length / scores.length : 0,
        perSubject: Object.fromEntries(
          all
            .filter((s) => scores.some((x) => x.subject === s.id))
            .map((s) => [
              s.id,
              { ...tally(scores.filter((x) => x.subject === s.id)), ...spentBy[arm]![s.id] },
            ]),
        ),
        ...spent[arm],
        scores,
      },
    ]),
  );
  const art = await Promise.all(
    [1, 2, 3, 4, 5, 6].map(async (n) => ({
      file: `art-${n}.png`,
      sha256: sha256(new Uint8Array(await readFile(join(dir, `art-${n}.png`)))),
      use: STYLE_CELLS.includes(n - 1) ? "style reference" : "judge anchor",
    })),
  );
  const out = {
    ...results,
    method: {
      look: LOOK,
      notes: NOTES,
      passScore: PASS_SCORE,
      candidatesPerSubject: CANDIDATES,
      imageModel: routes.still.model,
      judgeModel: routes.vision.model,
      judge:
        "the set audit's style prompt (src/commands/audit.ts stylePrompt), image 1 against the three held-out anchors",
      art,
    },
    [kind]: {
      subjects: all
        .filter((s) => Object.values(arms).some((a) => a.some((x) => x.subject === s.id)))
        .map((s) => s.id),
      styleSent,
      ...summary,
      at: new Date().toISOString(),
    },
  };
  await mkdir(dirname(RESULTS), { recursive: true });
  await writeFile(RESULTS, `${JSON.stringify(out, null, 2)}\n`);
  for (const [arm, s] of Object.entries(summary))
    console.log(
      `${kind} ${arm}: ${s.passed}/${s.candidates} passed (${(s.passRate * 100).toFixed(0)}%), mean ${s.meanScore.toFixed(2)}`,
    );
  for (const [arm, s] of Object.entries(summary))
    for (const [id, t] of Object.entries(s.perSubject))
      console.log(
        `${kind} ${arm} ${id}: ${t.passed}/${t.candidates} passed, mean ${t.meanScore.toFixed(2)}`,
      );
  if (empty.size > 0) throw new Error(`stages that made no candidate: ${[...empty].join(", ")}`);
}

const [step, arg] = ARGS;
// The seed art is both arms' shared input, made once on the default route.
if (step === "seed" && MODEL === undefined) await seed();
else if (step === "measure" && (arg === "character" || arg === "prop")) await measure(arg);
else {
  console.error(
    "usage: node scripts/style-references-bench.ts seed | measure <character|prop> [--model <id>] [--work <dir>] [--keep <dir>] [--subjects <id,id>] [--results <path>]",
  );
  process.exit(2);
}
