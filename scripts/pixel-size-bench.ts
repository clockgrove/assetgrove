/**
 * #913's live measure: does pixel art come out at the asked art height? #867's 20 pixel-grid
 * subjects (`bench/best-vs-best/sprite/`) go through the shipped `still` generator, as `stage` runs
 * it, under a pixel-rendering profile whose specs ask `frames.artHeight` 48 in a 96 x 96 frame, on
 * `openai/gpt-image-2` (the default route) and `google/gemini-nano-banana-3` (the `still` route
 * moved to it, as a developer's settings would move it).
 *
 * Per result: the art's measured size (the delivered frame's opaque box), whether it is within one
 * sixth of 48 (40 to 56), the candidate's own `pixel-grid` and `pixel-fit` reasons, an independent
 * grid detection on the delivered PNG (no grid of 2 or more frame pixels per art pixel may be found),
 * the `fit-art` step's report, and the cost of every call the candidate made. Results go to
 * `bench/pixel-size/`: `results.json`, `table.md` and each delivered frame. `PIXEL_SIZE_DIR` writes
 * elsewhere and `PIXEL_SIZE_SUBJECTS` (comma-separated) runs only those subjects, for probes.
 *
 * Paid calls go through the best-vs-best bench's caps and ledger (`scripts/best-vs-best-lib.ts`).
 * `node scripts/pixel-size-bench.ts [arm...]` makes only the results that are missing.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stillGenerator } from "../src/generators/image.ts";
import { detectPixelGrid } from "../src/image/pixel-grid.ts";
import { createRaster, decodeImage, encodePng, opaqueBox } from "../src/image/raster.ts";
import { resampleTo } from "../src/image/resample.ts";
import type { AssetSpec, Reason, StyleBible, TargetProfile } from "../src/types.ts";
import { sampleProfile } from "../src/testing/samples.ts";
import { benchRoutes, NB3, openBench, pool, ROOT } from "./best-vs-best-lib.ts";

const DIR = process.env["PIXEL_SIZE_DIR"] ?? join(ROOT, "bench/pixel-size");
const SPRITES = join(ROOT, "bench/best-vs-best/sprite");
const slug = (s: string) => s.replace(/^an? /, "").replace(/\W+/g, "-");
const ASKED = 48;
const BAND = [40, 56] as const;
const FRAME = { width: 96, height: 96 };

/** #867's 20 pixel-grid subjects, as `scripts/best-vs-best.ts` test 1 asks them. */
const SUBJECTS = [
  "a round clay pot",
  "a wooden barrel",
  "a red mushroom",
  "a small green shrub",
  "a stone lantern",
  "a treasure chest",
  "a blue potion bottle",
  "a wooden signpost",
  "a yellow chick",
  "a grey cat sitting",
  "a garden gnome hat on a post",
  "a leafy tree",
  "a brass key",
  "a loaf of bread",
  "a watering can",
  "a campfire",
  "a snail",
  "an apple",
  "a wooden chair",
  "a lit candle",
];

const ARMS = [
  { id: "gpt-image-2", model: "openai/gpt-image-2", routes: benchRoutes(undefined, ["still"]) },
  { id: "nano-banana-3", model: NB3, routes: benchRoutes(NB3, ["still"]) },
];

/** A neutral 32-colour palette of our own; the profile keeps full colour, so it only guides. */
const PALETTE = [
  "#000000",
  "#1a1c2c",
  "#3b3b4f",
  "#5d5d70",
  "#8b8b9c",
  "#c2c2d1",
  "#f4f4f4",
  "#ffffff",
  "#5a2d1a",
  "#8a4b2a",
  "#b8743c",
  "#e0a96d",
  "#f2d5a0",
  "#6b1e1e",
  "#b22b2b",
  "#e84a3a",
  "#f08a3c",
  "#f7c64a",
  "#fff17a",
  "#2e5a1e",
  "#4c8a2e",
  "#7cc24a",
  "#b8e070",
  "#1e3a5a",
  "#2e6ab0",
  "#4aa0e0",
  "#8ad0f0",
  "#4a2e6a",
  "#8a4ab0",
  "#d07ad0",
  "#a0705a",
  "#705040",
];

const profile: TargetProfile = sampleProfile({
  frames: { width: FRAME.width, height: FRAME.height, maxEdge: 256 },
  style: { rendering: "pixel" },
});

const bible: StyleBible = {
  format: "assetgrove-style-bible/1",
  version: "pixel-size-913",
  referenceLicense: "NOASSERTION",
  palette: PALETTE,
  references: SUBJECTS.map((subject) => ({
    path: `refs/${slug(subject)}.png`,
    role: "subject reference",
    subject,
  })),
  perspective: "perspective.png",
  perspectiveDescription: "flat side view, the subject seen straight on",
  notes: ["pixel art game sprite with a limited palette and a dark outline"],
};

interface Result {
  arm: string;
  model: string;
  subject: string;
  file?: string;
  /** The delivered art's opaque box, in frame pixels (one art pixel each). */
  artSize?: { width: number; height: number };
  atAskedSize: boolean;
  pixelGrid?: Pick<Reason, "passed" | "reason">;
  pixelFit?: Pick<Reason, "passed" | "reason">;
  /** `detectPixelGrid` on the delivered PNG: null when no grid larger than one pixel is found. */
  redetected?: { size: { width: number; height: number } } | null;
  /** The `fit-art` step's report: the common factor (null: kept as recovered) and sizes. */
  fit?: unknown;
  passed: boolean;
  error?: string;
  costUsd: number;
  stillCostUsd: number;
  calls: Array<{ operation: string; model: string; costUsd: number; requestId: string }>;
  ms: number;
}

interface Results {
  issue: 913;
  asked: { artHeight: number; band: readonly [number, number]; frame: typeof FRAME };
  prompts: Record<string, string>;
  results: Result[];
}

async function loadResults(): Promise<Results> {
  const path = join(DIR, "results.json");
  if (existsSync(path)) return JSON.parse(await readFile(path, "utf8")) as Results;
  return {
    issue: 913,
    asked: { artHeight: ASKED, band: BAND, frame: FRAME },
    prompts: {},
    results: [],
  };
}

async function save(results: Results): Promise<void> {
  results.results.sort(
    (a, b) =>
      a.arm.localeCompare(b.arm) || SUBJECTS.indexOf(a.subject) - SUBJECTS.indexOf(b.subject),
  );
  await writeFile(join(DIR, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
  await writeFile(join(DIR, "table.md"), table(results));
}

/** How many times the generator redrew the still finer: its `still` calls after the first. */
const redrawn = (r: Result) =>
  Math.max(0, r.calls.filter((c) => c.operation === "still").length - 1);

function table(results: Results): string {
  const rows = ARMS.map((arm) => {
    const rs = results.results.filter((r) => r.arm === arm.id);
    const count = (f: (r: Result) => boolean) => rs.filter(f).length;
    const cost = rs.reduce((s, r) => s + r.costUsd, 0);
    return `| ${arm.model} | ${rs.length} | ${count((r) => r.passed)} | ${count((r) => r.atAskedSize)} | ${count((r) => r.pixelGrid?.passed === true)} | ${count((r) => r.redetected === null)} | ${count((r) => r.pixelFit?.passed === true)} | ${count((r) => redrawn(r) > 0)} | $${cost.toFixed(3)} |`;
  });
  const detail = results.results.map(
    (r) =>
      `| ${r.model} | ${r.subject} | ${r.artSize ? `${r.artSize.width}x${r.artSize.height}` : "-"} | ${(r.fit as { factor?: number | null } | undefined)?.factor ?? "-"} | ${r.pixelGrid?.passed ?? "-"} | ${r.redetected === undefined ? "-" : r.redetected === null ? "none" : `${r.redetected.size.width}x${r.redetected.size.height}`} | ${r.pixelFit?.passed ?? "-"} | ${redrawn(r)} | ${r.passed ? "pass" : "fail"} | $${r.costUsd.toFixed(4)} |${r.error ? ` ${r.error.replace(/\|/g, "/")}` : ""}`,
  );
  return [
    "# Pixel art at the asked art height (#913)",
    "",
    `Asked: art ${ASKED} px tall (pass: ${BAND[0]} to ${BAND[1]}, one sixth either side) in a ${FRAME.width}x${FRAME.height} frame, \`style.rendering: "pixel"\`, through the shipped \`still\` generator. A pass is within the band, \`pixel-grid\` passed, and no grid found again in the delivered PNG.`,
    "",
    "| model | results | passes | within the band | pixel-grid | no grid in the PNG | pixel-fit | redrawn finer | total cost |",
    "| ----- | ------- | ------ | --------------- | ---------- | ------------------ | --------- | ------------- | ---------- |",
    ...rows,
    "",
    "| model | subject | art size | fit factor | pixel-grid | grid in the PNG | pixel-fit | redrawn | result | cost |",
    "| ----- | ------- | -------- | ---------- | ---------- | --------------- | --------- | ------- | ------ | ---- |",
    ...detail,
    "",
  ].join("\n");
}

/** A plain light-grey perspective sample: a flat, straight-on view with nothing in it. */
function perspectivePng(): Uint8Array {
  const r = createRaster(64, 64);
  for (let i = 0; i < 64 * 64; i++) r.data.set([200, 200, 200, 255], i * 4);
  for (let x = 0; x < 64; x++) r.data.set([120, 120, 120, 255], (48 * 64 + x) * 4);
  return encodePng(r);
}

async function runOne(
  bench: ReturnType<typeof openBench>,
  arm: (typeof ARMS)[number],
  subject: string,
  seed: number,
  results: Results,
): Promise<Result> {
  const spec: AssetSpec = {
    kind: "still",
    assetId: slug(subject),
    subject,
    frames: { width: FRAME.width, height: FRAME.height, artHeight: ASKED },
  };
  const caller = bench.caller(arm.routes, `pixel-size ${arm.id} ${subject}`);
  const started = performance.now();
  const base = { arm: arm.id, model: arm.model, subject, atAskedSize: false, passed: false };
  const costs = () => {
    const calls = caller.records.map((c) => ({
      operation: c.operation,
      model: c.model,
      costUsd: c.costUsd,
      requestId: c.requestId,
    }));
    return {
      calls,
      costUsd: calls.reduce((s, c) => s + c.costUsd, 0),
      stillCostUsd: calls.filter((c) => c.operation === "still").reduce((s, c) => s + c.costUsd, 0),
      ms: Math.round(performance.now() - started),
    };
  };
  try {
    const candidate = await bench.cleared(`pixel-size ${arm.id} ${subject}`, () =>
      stillGenerator.generate({
        spec,
        specDir: DIR,
        bible,
        bibleDir: DIR,
        profile,
        call: caller,
        index: 0,
        seed,
      }),
    );
    results.prompts[arm.id] ??= candidate.prompt;
    const bytes = candidate.output.bytes;
    const file = `${arm.id}-${slug(subject)}.png`;
    await writeFile(join(DIR, file), bytes);
    const raster = decodeImage(bytes);
    const box = opaqueBox(raster);
    const artSize = box ? { width: box.width, height: box.height } : undefined;
    const again = detectPixelGrid(raster);
    const redetected = again.grid ? { size: again.grid.size } : null;
    const reason = (check: string) => {
      const r = candidate.qa.reasons.find((x) => x.check === check);
      return r && { passed: r.passed, reason: r.reason };
    };
    const pixelGrid = reason("pixel-grid");
    const pixelFit = reason("pixel-fit");
    const atAskedSize =
      artSize !== undefined && artSize.height >= BAND[0] && artSize.height <= BAND[1];
    const fit = candidate.steps?.find((s) => s.op === "fit-art")?.report;
    return {
      ...base,
      file,
      ...(artSize && { artSize }),
      atAskedSize,
      ...(pixelGrid && { pixelGrid }),
      ...(pixelFit && { pixelFit }),
      redetected,
      ...(fit && { fit }),
      passed: atAskedSize && pixelGrid?.passed === true && redetected === null,
      ...costs(),
    };
  } catch (error) {
    if ((error as Error).name.includes("Budget")) throw error;
    return { ...base, error: (error as Error).message.slice(0, 300), ...costs() };
  }
}

/**
 * Each subject's reference: #873's default-arm drawing of it (`bench/best-vs-best/sprite/`), averaged
 * down 32 times and smoothly enlarged 8 times, so it shows the subject's identity with no pixel grid
 * of its own to steer the art's size.
 */
function smoothReference(bytes: Uint8Array): Uint8Array {
  const src = decodeImage(bytes);
  const small = { width: Math.round(src.width / 32), height: Math.round(src.height / 32) };
  const down = resampleTo(src, 1 / 32, { x: 0, y: 0 }, small, "antialiased");
  const up = { width: small.width * 8, height: small.height * 8 };
  return encodePng(resampleTo(down, 8, { x: 0, y: 0 }, up, "antialiased"));
}

await mkdir(join(DIR, "refs"), { recursive: true });
const perspective = join(DIR, "perspective.png");
if (!existsSync(perspective)) await writeFile(perspective, perspectivePng());
for (const subject of SUBJECTS) {
  const ref = join(DIR, "refs", `${slug(subject)}.png`);
  if (!existsSync(ref))
    await writeFile(
      ref,
      smoothReference(await readFile(join(SPRITES, `default-${slug(subject)}.png`))),
    );
}
const wanted = process.argv.slice(2);
const bench = openBench();
const results = await loadResults();
const jobs = ARMS.filter((a) => wanted.length === 0 || wanted.includes(a.id))
  .flatMap((arm) => SUBJECTS.map((subject, i) => ({ arm, subject, seed: 913 + i })))
  .filter(
    (j) =>
      !process.env["PIXEL_SIZE_SUBJECTS"] ||
      process.env["PIXEL_SIZE_SUBJECTS"].split(",").includes(j.subject),
  )
  .filter((j) => !results.results.some((r) => r.arm === j.arm.id && r.subject === j.subject));
console.log(`pixel-size: ${jobs.length} results to make in ${DIR}`);
await pool(
  jobs.map((j) => async () => {
    const result = await runOne(bench, j.arm, j.subject, j.seed, results);
    // A gateway outage is not the model's result: it stays missing, for the next run to make.
    if (result.error?.includes("HTTP 503")) {
      console.log(`${j.arm.id} ${j.subject}: gateway unavailable, left for the next run`);
      return;
    }
    results.results.push(result);
    await save(results);
    console.log(
      `${j.arm.id} ${j.subject}: ${result.artSize ? `${result.artSize.width}x${result.artSize.height}` : "-"} ${result.passed ? "pass" : "fail"} $${result.costUsd.toFixed(4)}${result.error ? ` (${result.error})` : ""}`,
    );
  }),
  8,
);
await save(results);
console.log(`pixel-size: bench ledger spent $${bench.spentUsd().toFixed(4)} in all`);
