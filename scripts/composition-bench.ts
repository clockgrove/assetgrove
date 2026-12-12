/**
 * #916's live measure: does a still keep a caller's layout? One generic test layout, committed as
 * seed art in `bench/composition/` (`layout.png`: a few blocks, a path, a tower and a pond, seen from
 * above), goes through the shipped `still` generator as `stage` runs it, with the tower and the pond
 * as its two landmarks, on `openai/gpt-image-2` (the default `still` route, at `high` since #915)
 * and `google/gemini-nano-banana-3` (the `still` route moved to it, the labelled layout).
 *
 * Per candidate: each landmark's result from the shipped landmark check (where the decision model
 * found it, its distance and whether it is within the tolerance), whether every landmark was kept,
 * the delivered PNG and the cost of every call. Results go to `bench/composition/`: `results.json`
 * and `table.md`. `COMPOSITION_DIR` writes elsewhere and `COMPOSITION_CANDIDATES` sets how many
 * candidates each route makes (5 by default).
 *
 * Paid calls go through the best-vs-best bench's caps and ledger (`scripts/best-vs-best-lib.ts`):
 * each reserves against the cap and the ledger before it is made, as any paid call does.
 * `node scripts/composition-bench.ts [arm...]` makes only the results that are missing.
 * `node scripts/composition-bench.ts control` is the check's negative control: the first candidate
 * of each route turned 180 degrees, where both landmarks lie far from the caller's positions, goes
 * through the shipped landmark check alone; its results go to `control.json`.
 * `node scripts/composition-bench.ts recheck` runs the shipped landmark check again on each
 * delivered PNG already made (decision calls only) and replaces its landmark results, adding the
 * check's calls to its cost.
 * `node scripts/composition-bench.ts full-frame` is #954's live measure: the same spec, which its
 * composition now makes full-frame, on `google/gemini-nano-banana-3` (`FULL_FRAME_CANDIDATES`, 3 by
 * default). Per candidate: the delivered PNG's size and how many of its pixels are not opaque, the
 * `full-frame` and `landmark` reasons of its QA record and its `fullFrame` provenance. Results go to
 * `full-frame.json` and `full-frame.md`; candidates already made are kept.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LandmarkResult } from "../src/composition.ts";
import { FULL_FRAME_CHECK } from "../src/full-frame.ts";
import { checkLandmarks } from "../src/composition.ts";
import { stillGenerator } from "../src/generators/image.ts";
import { createRaster, decodeImage, encodePng, getPixel, setPixel } from "../src/image/raster.ts";
import type { Raster } from "../src/image/raster.ts";
import type { AssetSpec, Landmark, Reason, StyleBible, TargetProfile } from "../src/types.ts";
import { sampleProfile } from "../src/testing/samples.ts";
import { benchRoutes, NB3, openBench, pool, ROOT } from "./best-vs-best-lib.ts";
import { requireFetched } from "./lfs-fetched.ts";

const DIR = process.env["COMPOSITION_DIR"] ?? join(ROOT, "bench/composition");
const CANDIDATES = Number(process.env["COMPOSITION_CANDIDATES"] ?? 5);
const SIDE = 512;

/** The layout's two landmarks, in its pixels; a tenth of its width either way is kept. */
export const LANDMARKS: Landmark[] = [
  { name: "stone tower", x: 384, y: 128, tolerance: 51 },
  { name: "pond", x: 128, y: 384, tolerance: 51 },
];

const ARMS = [
  { id: "gpt-image-2", model: "openai/gpt-image-2", routes: benchRoutes(undefined, ["still"]) },
  { id: "nano-banana-3", model: NB3, routes: benchRoutes(NB3, ["still"]) },
];

const PALETTE = [
  "#2b2b2b",
  "#5a5a5a",
  "#8c8c8c",
  "#c8c8c8",
  "#f0f0f0",
  "#4a3a2a",
  "#7a5c3a",
  "#b08850",
  "#d8c090",
  "#2e5a1e",
  "#4c8a2e",
  "#7cc24a",
  "#1e3a5a",
  "#2e6ab0",
  "#6aa8e0",
  "#8a2a2a",
];

const profile: TargetProfile = sampleProfile({
  frames: { width: SIDE, height: SIDE, maxEdge: 1024 },
});

const bible: StyleBible = {
  format: "assetgrove-style-bible/1",
  version: "composition-916",
  referenceLicense: "NOASSERTION",
  palette: PALETTE,
  references: [{ path: "tower.png", role: "subject reference", subject: "village" }],
  perspective: "perspective.png",
  perspectiveDescription: "seen from straight above, top-down",
  subjects: {
    village: {
      description:
        "a small village seen from straight above: grey stone houses, a dirt path, a round stone tower and a pond",
    },
  },
  notes: ["hand-painted game backdrop with soft shading and muted colours"],
};

const fillRect = (r: Raster, x0: number, y0: number, w: number, h: number, c: number[]) => {
  for (let y = y0; y < y0 + h; y++)
    for (let x = x0; x < x0 + w; x++) setPixel(r, x, y, [c[0]!, c[1]!, c[2]!, 255]);
};
const fillDisc = (r: Raster, cx: number, cy: number, radius: number, c: number[]) => {
  for (let y = cy - radius; y <= cy + radius; y++)
    for (let x = cx - radius; x <= cx + radius; x++)
      if ((x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2)
        setPixel(r, x, y, [c[0]!, c[1]!, c[2]!, 255]);
};

/**
 * The seed layout, a blocked-out level seen from above: flat colours only. A tan path from the
 * bottom edge to the right edge, three grey house blocks, the tower (a dark disc) and the pond (a
 * blue disc) at the landmarks' positions.
 */
export function layoutRaster(): Raster {
  const r = createRaster(SIDE, SIDE);
  fillRect(r, 0, 0, SIDE, SIDE, [200, 200, 200]);
  const tan = [214, 190, 140];
  // The path: up from the bottom edge at x 256, then right along y 256 to the right edge.
  fillRect(r, 236, 256, 40, SIDE - 256, tan);
  fillRect(r, 236, 236, SIDE - 236, 40, tan);
  const grey = [110, 110, 110];
  fillRect(r, 60, 60, 120, 90, grey);
  fillRect(r, 300, 320, 90, 120, grey);
  fillRect(r, 60, 200, 100, 60, grey);
  fillDisc(r, LANDMARKS[0]!.x, LANDMARKS[0]!.y, 48, [60, 60, 60]);
  fillDisc(r, LANDMARKS[1]!.x, LANDMARKS[1]!.y, 64, [70, 120, 200]);
  return r;
}

/** The village's subject reference: a round stone tower seen from above, plain shading. */
function towerRaster(): Raster {
  const r = createRaster(256, 256);
  fillRect(r, 0, 0, 256, 256, [200, 200, 200]);
  fillDisc(r, 128, 128, 100, [90, 90, 96]);
  fillDisc(r, 128, 128, 80, [130, 128, 124]);
  fillDisc(r, 128, 128, 30, [70, 66, 60]);
  return r;
}

/** A top-down perspective sample: a grid of squares seen from straight above. */
function perspectiveRaster(): Raster {
  const r = createRaster(128, 128);
  for (let y = 0; y < 128; y++)
    for (let x = 0; x < 128; x++) {
      const line = x % 32 === 0 || y % 32 === 0;
      setPixel(r, x, y, line ? [120, 120, 120, 255] : [220, 220, 220, 255]);
    }
  return r;
}

interface Result {
  arm: string;
  model: string;
  candidate: number;
  file?: string;
  landmarks?: LandmarkResult[];
  /** Whether every landmark was within its tolerance. */
  kept: boolean;
  error?: string;
  costUsd: number;
  calls: Array<{ operation: string; model: string; costUsd: number; requestId: string }>;
  ms: number;
}

interface Results {
  issue: 916;
  landmarks: Landmark[];
  prompts: Record<string, string>;
  results: Result[];
}

async function loadResults(): Promise<Results> {
  const path = join(DIR, "results.json");
  if (existsSync(path)) return JSON.parse(await readFile(path, "utf8")) as Results;
  return { issue: 916, landmarks: LANDMARKS, prompts: {}, results: [] };
}

function table(results: Results): string {
  const rows = ARMS.map((arm) => {
    const rs = results.results.filter((r) => r.arm === arm.id);
    const made = rs.filter((r) => r.error === undefined);
    const each = LANDMARKS.map(
      (l) => made.filter((r) => r.landmarks?.find((x) => x.name === l.name)?.within).length,
    );
    const cost = rs.reduce((s, r) => s + r.costUsd, 0);
    return `| ${arm.model} | ${rs.length} | ${made.length} | ${made.filter((r) => r.kept).length} | ${each.join(" | ")} | $${cost.toFixed(3)} |`;
  });
  const detail = results.results.map((r) => {
    const at = (name: string) => {
      const l = r.landmarks?.find((x) => x.name === name);
      return l
        ? `(${l.found.x}, ${l.found.y}) ${l.distance} px ${l.within ? "within" : "out"}`
        : "-";
    };
    return `| ${r.model} | ${r.candidate} | ${LANDMARKS.map((l) => at(l.name)).join(" | ")} | ${r.error ? `error: ${r.error.replace(/\|/g, "/").slice(0, 120)}` : r.kept ? "kept" : "moved"} | $${r.costUsd.toFixed(4)} |`;
  });
  return [
    "# A still keeps a caller's layout and landmarks (#916)",
    "",
    `The seed layout \`layout.png\` (${SIDE}x${SIDE}, seen from above) with two landmarks: ${LANDMARKS.map((l) => `${l.name} at (${l.x}, ${l.y}), tolerance ${l.tolerance} px`).join("; ")}. Each candidate goes through the shipped \`still\` generator; the shipped landmark check locates each landmark on the decision model.`,
    "",
    `| model | candidates | made | kept every landmark | ${LANDMARKS.map((l) => `${l.name} within`).join(" | ")} | total cost |`,
    `| ----- | ---------- | ---- | ------------------- | ${LANDMARKS.map(() => "---").join(" | ")} | ---------- |`,
    ...rows,
    "",
    `| model | candidate | ${LANDMARKS.map((l) => l.name).join(" | ")} | result | cost |`,
    `| ----- | --------- | ${LANDMARKS.map(() => "---").join(" | ")} | ------ | ---- |`,
    ...detail,
    "",
  ].join("\n");
}

async function save(results: Results): Promise<void> {
  results.results.sort((a, b) => a.arm.localeCompare(b.arm) || a.candidate - b.candidate);
  await writeFile(join(DIR, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
  await writeFile(join(DIR, "table.md"), table(results));
}

const spec: AssetSpec = {
  kind: "still",
  assetId: "village",
  composition: { image: "layout.png", landmarks: LANDMARKS },
};

async function runOne(
  bench: ReturnType<typeof openBench>,
  arm: (typeof ARMS)[number],
  candidate: number,
  results: Results,
): Promise<Result> {
  const what = `composition ${arm.id} ${candidate}`;
  const caller = bench.caller(arm.routes, what);
  const started = performance.now();
  const base = { arm: arm.id, model: arm.model, candidate, kept: false };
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
      ms: Math.round(performance.now() - started),
    };
  };
  try {
    const made = await bench.cleared(what, () =>
      stillGenerator.generate({
        spec,
        specDir: DIR,
        bible,
        bibleDir: DIR,
        profile,
        call: caller,
        index: candidate - 1,
        seed: 916 + candidate,
      }),
    );
    results.prompts[arm.id] ??= made.prompt;
    const file = `${arm.id}-${candidate}.png`;
    await writeFile(join(DIR, file), made.output.bytes);
    const recorded = made.parameters["composition"] as {
      landmarks: LandmarkResult[];
      kept: boolean;
    };
    return { ...base, file, landmarks: recorded.landmarks, kept: recorded.kept, ...costs() };
  } catch (error) {
    if ((error as Error).name.includes("Budget")) throw error;
    return { ...base, error: (error as Error).message.slice(0, 300), ...costs() };
  }
}

interface FullFrameResult {
  candidate: number;
  file?: string;
  size?: { width: number; height: number };
  /** Pixels of the delivered file whose alpha is not 255. */
  notOpaque?: number;
  /** The candidate's QA reasons of the `full-frame` and `landmark` checks, as recorded. */
  reasons?: Reason[];
  fullFrame?: unknown;
  landmarks?: LandmarkResult[];
  kept: boolean;
  error?: string;
  costUsd: number;
  calls: Array<{ operation: string; model: string; costUsd: number; requestId: string }>;
}

/** #954: the seed layout staged full-frame on Nano Banana 3, each delivered file checked for alpha. */
async function fullFrame(bench: ReturnType<typeof openBench>): Promise<void> {
  const path = join(DIR, "full-frame.json");
  const arm = ARMS.find((a) => a.id === "nano-banana-3")!;
  const count = Number(process.env["FULL_FRAME_CANDIDATES"] ?? 3);
  const doc: { issue: 954; model: string; results: FullFrameResult[] } = existsSync(path)
    ? JSON.parse(await readFile(path, "utf8"))
    : { issue: 954, model: arm.model, results: [] };
  for (let candidate = 1; candidate <= count; candidate++) {
    if (doc.results.some((r) => r.candidate === candidate && r.error === undefined)) continue;
    doc.results = doc.results.filter((r) => r.candidate !== candidate);
    const what = `composition full-frame ${candidate}`;
    const caller = bench.caller(arm.routes, what);
    const costs = () => {
      const calls = caller.records.map((c) => ({
        operation: c.operation,
        model: c.model,
        costUsd: c.costUsd,
        requestId: c.requestId,
      }));
      return { calls, costUsd: calls.reduce((s, c) => s + c.costUsd, 0) };
    };
    let result: FullFrameResult;
    try {
      const made = await bench.cleared(what, () =>
        stillGenerator.generate({
          spec,
          specDir: DIR,
          bible,
          bibleDir: DIR,
          profile,
          call: caller,
          index: candidate - 1,
          seed: 954 + candidate,
        }),
      );
      const file = `full-frame-${arm.id}-${candidate}.png`;
      await writeFile(join(DIR, file), made.output.bytes);
      const delivered = decodeImage(made.output.bytes);
      let notOpaque = 0;
      for (let i = 3; i < delivered.data.length; i += 4) if (delivered.data[i] !== 255) notOpaque++;
      const recorded = made.parameters["composition"] as {
        landmarks: LandmarkResult[];
        kept: boolean;
      };
      result = {
        candidate,
        file,
        size: { width: delivered.width, height: delivered.height },
        notOpaque,
        reasons: made.qa.reasons.filter((r) => [FULL_FRAME_CHECK, "landmark"].includes(r.check)),
        fullFrame: made.parameters["fullFrame"],
        landmarks: recorded.landmarks,
        kept: recorded.kept,
        ...costs(),
      };
    } catch (error) {
      if ((error as Error).name.includes("Budget")) throw error;
      result = {
        candidate,
        kept: false,
        error: (error as Error).message.slice(0, 300),
        ...costs(),
      };
    }
    doc.results.push(result);
    doc.results.sort((a, b) => a.candidate - b.candidate);
    await writeFile(path, `${JSON.stringify(doc, null, 2)}\n`);
    const said =
      result.error ??
      `${result.notOpaque} pixels not opaque, landmarks ${result.kept ? "kept" : "moved"}`;
    console.log(`full-frame ${candidate}: ${said} $${result.costUsd.toFixed(4)}`);
  }
  const rows = doc.results.map((r) => {
    const at = (name: string) => {
      const l = r.landmarks?.find((x) => x.name === name);
      return l ? `${l.distance} px ${l.within ? "within" : "out"}` : "-";
    };
    const size = r.size ? `${r.size.width}x${r.size.height}` : "-";
    const outcome = r.error
      ? `error: ${r.error.replace(/\|/g, "/").slice(0, 120)}`
      : r.kept
        ? "kept"
        : "moved";
    return `| ${r.candidate} | ${size} | ${r.notOpaque ?? "-"} | ${LANDMARKS.map((l) => at(l.name)).join(" | ")} | ${outcome} | $${r.costUsd.toFixed(4)} |`;
  });
  const intro = `The seed layout \`layout.png\` staged through the shipped \`still\` generator on \`${arm.model}\`. Its composition reference makes it full-frame: no background removal, every pixel opaque. Landmarks and tolerances as in [table.md](table.md).`;
  await writeFile(
    join(DIR, "full-frame.md"),
    [
      "# A still can be a whole opaque scene (#954)",
      "",
      intro,
      "",
      `| candidate | size | pixels not opaque | ${LANDMARKS.map((l) => l.name).join(" | ")} | landmarks | cost |`,
      `| --------- | ---- | ----------------- | ${LANDMARKS.map(() => "---").join(" | ")} | --------- | ---- |`,
      ...rows,
      "",
    ].join("\n"),
  );
  console.log(`composition: bench ledger spent $${bench.spentUsd().toFixed(4)} in all`);
}

requireFetched(DIR);
await mkdir(DIR, { recursive: true });
for (const [name, raster] of [
  ["layout.png", layoutRaster],
  ["tower.png", towerRaster],
  ["perspective.png", perspectiveRaster],
] as const) {
  const path = join(DIR, name);
  if (!existsSync(path)) await writeFile(path, encodePng(raster()));
}
if (process.env["COMPOSITION_SEED_ONLY"] === "1") process.exit(0);
const wanted = process.argv.slice(2);
const bench = openBench();
if (wanted[0] === "control") {
  const control = [];
  for (const arm of ARMS) {
    const file = `${arm.id}-1.png`;
    const src = decodeImage(await readFile(join(DIR, file)));
    const turned = createRaster(src.width, src.height);
    for (let y = 0; y < src.height; y++)
      for (let x = 0; x < src.width; x++)
        setPixel(turned, src.width - 1 - x, src.height - 1 - y, getPixel(src, x, y));
    const what = `composition control ${file}`;
    const caller = bench.caller(benchRoutes(undefined, []), what);
    const layout = { width: SIDE, height: SIDE };
    const checked = await bench.cleared(what, () =>
      checkLandmarks(
        caller,
        { reference: {} as never, size: layout, landmarks: LANDMARKS },
        turned,
      ),
    );
    control.push({ file, turned: 180, landmarks: checked.results });
  }
  await writeFile(join(DIR, "control.json"), `${JSON.stringify(control, null, 2)}\n`);
  console.log(JSON.stringify(control.map((c) => c.landmarks.map((l) => l.within))));
  process.exit(0);
}
if (wanted[0] === "full-frame") {
  await fullFrame(bench);
  process.exit(0);
}
if (wanted[0] === "recheck") {
  const results = await loadResults();
  const layout = { width: SIDE, height: SIDE };
  for (const r of results.results) {
    if (r.file === undefined) continue;
    const what = `composition recheck ${r.file}`;
    const caller = bench.caller(benchRoutes(undefined, []), what);
    const delivered = decodeImage(await readFile(join(DIR, r.file)));
    const checked = await bench.cleared(what, () =>
      checkLandmarks(
        caller,
        { reference: {} as never, size: layout, landmarks: LANDMARKS },
        delivered,
      ),
    );
    r.landmarks = checked.results;
    r.kept = checked.results.every((l) => l.within);
    for (const c of caller.records) {
      r.calls.push({
        operation: c.operation,
        model: c.model,
        costUsd: c.costUsd,
        requestId: c.requestId,
      });
      r.costUsd += c.costUsd;
    }
    console.log(`${r.file}: ${r.kept ? "kept" : "moved"}`);
  }
  await save(results);
  console.log(`composition: bench ledger spent $${bench.spentUsd().toFixed(4)} in all`);
  process.exit(0);
}
const results = await loadResults();
const jobs = ARMS.filter((a) => wanted.length === 0 || wanted.includes(a.id))
  .flatMap((arm) => Array.from({ length: CANDIDATES }, (_, i) => ({ arm, candidate: i + 1 })))
  .filter((j) => !results.results.some((r) => r.arm === j.arm.id && r.candidate === j.candidate));
console.log(`composition: ${jobs.length} candidates to make in ${DIR}`);
await pool(
  jobs.map((j) => async () => {
    const result = await runOne(bench, j.arm, j.candidate, results);
    // A gateway outage or a client-side timeout is not the model's result: it is left for the next run.
    if (result.error?.includes("HTTP 503") || result.error?.includes("HTTP 408")) {
      console.log(`${j.arm.id} ${j.candidate}: gateway unavailable, left for the next run`);
      return;
    }
    results.results.push(result);
    await save(results);
    console.log(
      `${j.arm.id} ${j.candidate}: ${result.error ? `error (${result.error})` : result.kept ? "kept" : "moved"} $${result.costUsd.toFixed(4)}`,
    );
  }),
  // gpt-image-2 at `high` timed out (HTTP 408) with five calls at once on the first run.
  2,
);
await save(results);
console.log(`composition: bench ledger spent $${bench.spentUsd().toFixed(4)} in all`);
