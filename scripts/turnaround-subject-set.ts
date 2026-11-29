/**
 * The labelled synthetic set the `turnaround:not-subject` check is measured on (#627), and its
 * measurement. Two steps, each through the product's spend controls (test/real/budget.ts):
 *
 * - `node scripts/turnaround-subject-set.ts generate` asks the gateway's image model for each
 *   source of `test/fixtures/turnaround-subject/set.json` that has no file yet: turnaround sheets of
 *   a made-up subject alone, sheets of the same subject with another animal, a person or a scene in
 *   them, and lone distractors (an animal, a person) and scenes for the cases composed in code. Each
 *   source is stored at 512 px and its sha256 written into the manifest.
 * - `node scripts/turnaround-subject-set.ts measure` builds every case (a generated sheet, or a
 *   subject-alone sheet with a distractor or a scene composed into some of its views), judges each
 *   one `REPEATS` times with the product's own decision (`judgeSubject` on the `turnaround-subject`
 *   route) and prints the stability entry. It writes nothing under src/: a person lands the entry in
 *   src/qa/stability.json by a pull request, and docs/decisions.md records the result.
 *
 * Needs AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint the provider is
 * pointed at (a relay). The real checks' ledger (`ASSETGROVE_REAL_LEDGER`) counts every call.
 */
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRaster, decodeImage, encodePng, opaqueBox } from "../src/image/raster.ts";
import type { Raster } from "../src/image/raster.ts";
import { resampleTo } from "../src/image/resample.ts";
import { qualifies, TURNAROUND_SUBJECT_CHECK } from "../src/qa/stability.ts";
import type { StabilityEntry } from "../src/qa/stability.ts";
import { sha256 } from "../src/request.ts";
import { defaultRoutes } from "../src/routes.ts";
import type { Routes } from "../src/routes.ts";
import { matteFigure } from "../src/sheet/matte.ts";
import { wholeImageFigure } from "../src/sheet/slice.ts";
import { resolveStyle } from "../src/style.ts";
import { judgeSubject, layoutViews, turnaroundCells } from "../src/turnaround.ts";
import type { TurnaroundLayout, TurnaroundView } from "../src/turnaround.ts";
import { realBudget } from "../test/real/budget.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SET_DIR = join(ROOT, "test/fixtures/turnaround-subject");
const MANIFEST = join(SET_DIR, "set.json");
const SIDE = 512;
const REPEATS = 3;
/** The image model's upper bound per 1024 px image at its default quality ($0.024 measured, #638). */
const IMAGE_ESTIMATE_USD = 0.03;

interface Source {
  file: string;
  /** What the image model was asked for. */
  prompt: string;
  /** The size asked for when not the square default: `1024x1536` for a three-cell column. */
  size?: "1024x1536";
  sha256?: string;
}

interface SetCase {
  id: string;
  subject: string;
  description: string;
  /** Whether every view shows the subject alone. */
  alone: boolean;
  /** What else a not-alone case shows: `animal`, `person` or `scene`. */
  shows?: "animal" | "person" | "scene";
  /** A generated sheet, used as it is. */
  sheet?: string;
  /** A subject-alone sheet with `add` (a source) composed into `views`. */
  compose?: { base: string; add: string; views: TurnaroundView[] };
  /** The sheet's layout when not 2 x 2 of four views: a flat subject's three cells (#638). */
  layout?: TurnaroundLayout;
}

interface Manifest {
  format: "assetgrove-turnaround-subject-set/1";
  model: string;
  sources: Source[];
  cases: SetCase[];
}

const style = resolveStyle(undefined);

function scaleTo(image: Raster, width: number, height: number): Raster {
  const scale = Math.min(width / image.width, height / image.height);
  return resampleTo(image, scale, { x: 0, y: 0 }, { width, height }, "antialiased");
}

/** Source-over of `top` onto `base` at (x, y). */
function paste(base: Raster, top: Raster, x: number, y: number): void {
  for (let ty = 0; ty < top.height; ty++)
    for (let tx = 0; tx < top.width; tx++) {
      const bx = x + tx;
      const by = y + ty;
      if (bx < 0 || by < 0 || bx >= base.width || by >= base.height) continue;
      const t = (ty * top.width + tx) * 4;
      const a = (top.data[t + 3] as number) / 255;
      if (a === 0) continue;
      const b = (by * base.width + bx) * 4;
      for (let k = 0; k < 3; k++)
        base.data[b + k] = Math.round(
          (top.data[t + k] as number) * a + (base.data[b + k] as number) * (1 - a),
        );
      base.data[b + 3] = 255;
    }
}

/** The figure of an image on a plain background, cut out and cropped to its opaque box. */
function cutOut(image: Raster): Raster {
  const matted = matteFigure(wholeImageFigure(image), style).image;
  const box = opaqueBox(matted) ?? { x: 0, y: 0, width: matted.width, height: matted.height };
  const out = createRaster(box.width, box.height);
  for (let y = 0; y < box.height; y++) {
    const from = ((box.y + y) * matted.width + box.x) * 4;
    out.data.set(matted.data.subarray(from, from + box.width * 4), y * box.width * 4);
  }
  return out;
}

/** One view with a distractor beside the subject, or the subject over a scene. */
function composeView(view: Raster, add: Raster, shows: SetCase["shows"]): Raster {
  if (shows === "scene") {
    const out = scaleTo(add, view.width, view.height);
    const subject = matteFigure(wholeImageFigure(view), style).image;
    paste(out, subject, 0, 0);
    return out;
  }
  const out = createRaster(view.width, view.height);
  out.data.set(view.data);
  const figure = cutOut(add);
  const scale = Math.min((view.height * 0.55) / figure.height, (view.width * 0.45) / figure.width);
  const small = resampleTo(
    figure,
    scale,
    { x: 0, y: 0 },
    {
      width: Math.max(1, Math.round(figure.width * scale)),
      height: Math.max(1, Math.round(figure.height * scale)),
    },
    "antialiased",
  );
  paste(out, small, view.width - small.width - 6, view.height - small.height - 6);
  return out;
}

async function load(file: string): Promise<Raster> {
  return decodeImage(new Uint8Array(await readFile(join(SET_DIR, file))));
}

const SQUARE: TurnaroundLayout = { columns: 2, rows: 2 };

/** A case's views (four, or a flat subject's three), as `judgeSubject` is given them. */
async function viewsOf(
  c: SetCase,
  sources: Map<string, Raster>,
): Promise<Partial<Record<TurnaroundView, Raster>>> {
  const sheet = sources.get((c.sheet ?? c.compose?.base) as string) as Raster;
  const cells = turnaroundCells(sheet, c.layout ?? SQUARE);
  if (!c.compose) return cells;
  const add = sources.get(c.compose.add) as Raster;
  for (const view of c.compose.views)
    cells[view] = composeView(cells[view] as Raster, add, c.shows);
  return cells;
}

async function readManifest(): Promise<Manifest> {
  return JSON.parse(await readFile(MANIFEST, "utf8")) as Manifest;
}

function budgetFor() {
  const baseURL = process.env["AI_GATEWAY_BASE_URL"];
  return realBudget({
    providers: {
      "vercel-ai-gateway": {
        limit: { kind: "key-budget", usd: 8 },
        ...(baseURL !== undefined && baseURL !== "" && { baseURL }),
      },
    },
  });
}

async function generate(): Promise<void> {
  const manifest = await readManifest();
  const missing = manifest.sources.filter((s) => !existsSync(join(SET_DIR, s.file)));
  console.log(`${missing.length} source(s) to generate`);
  if (missing.length === 0) return;
  const rb = budgetFor();
  const gateway = rb.provider("vercel-ai-gateway");
  const still = {
    ...defaultRoutes.still,
    model: manifest.model,
    estimatedCostUsd: IMAGE_ESTIMATE_USD,
  };
  // A three-cell column is asked for on `sheet`, at its own size; every other source on `still`.
  const routes: Routes = {
    ...defaultRoutes,
    still,
    sheet: { ...still, size: "1024x1536", estimatedCostUsd: IMAGE_ESTIMATE_USD * 1.5 },
  };
  const { caller } = rb.caller(
    gateway,
    missing.length * IMAGE_ESTIMATE_USD * 1.5,
    "turnaround subject set",
    routes,
  );
  for (const source of missing) {
    const image = await rb.cleared("turnaround subject set", () =>
      caller.image(source.size ? "sheet" : "still", source.prompt, []),
    );
    const raster = decodeImage(image.bytes);
    // Stored at SIDE px on the long side, keeping the sheet's proportions.
    const scale = SIDE / Math.max(raster.width, raster.height);
    const bytes = encodePng(
      scaleTo(raster, Math.round(raster.width * scale), Math.round(raster.height * scale)),
    );
    await writeFile(join(SET_DIR, source.file), bytes);
    source.sha256 = sha256(bytes);
    await writeFile(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`generated ${source.file}`);
  }
  console.log(`budget left: $${rb.budgetLeftUsd().toFixed(4)}`);
}

async function measure(): Promise<void> {
  const manifest = await readManifest();
  const sources = new Map<string, Raster>();
  for (const s of manifest.sources) {
    const bytes = new Uint8Array(await readFile(join(SET_DIR, s.file)));
    if (sha256(bytes) !== s.sha256) throw new Error(`${s.file} does not match its recorded sha256`);
    sources.set(s.file, decodeImage(bytes));
  }
  const rb = budgetFor();
  const gateway = rb.provider("vercel-ai-gateway");
  const route = defaultRoutes["turnaround-subject"] as Routes[string];
  const views = manifest.cases.reduce((n, c) => n + layoutViews(c.layout ?? SQUARE).length, 0);
  const forecast = views * REPEATS * route.estimatedCostUsd;
  const { caller } = rb.caller(gateway, forecast, "turnaround subject measure");
  let agreed = 0;
  let falsePasses = 0;
  let falseFails = 0;
  for (const c of manifest.cases) {
    const cells = await viewsOf(c, sources);
    const answers: boolean[] = [];
    for (let r = 0; r < REPEATS; r++) {
      const reason = await rb.cleared("turnaround subject measure", () =>
        judgeSubject(caller, {
          subject: c.subject,
          description: c.description,
          cells,
          views: layoutViews(c.layout ?? SQUARE),
        }),
      );
      answers.push(reason.passed);
      console.log(`${c.id} #${r + 1}: ${reason.passed ? "alone" : reason.reason}`);
    }
    if (answers.every((a) => a === answers[0])) agreed++;
    // A case counts as wrong when any repeat gave the wrong answer.
    if (answers.some((a) => a !== c.alone)) {
      if (c.alone) falseFails++;
      else falsePasses++;
    }
  }
  const passCases = manifest.cases.filter((c) => c.alone).length;
  const entry: StabilityEntry = {
    checkId: TURNAROUND_SUBJECT_CHECK.id,
    version: TURNAROUND_SUBJECT_CHECK.version,
    model: route.model,
    cases: manifest.cases.length,
    passCases,
    failCases: manifest.cases.length - passCases,
    falsePasses,
    falseFails,
    repeats: REPEATS,
    // Rounded down, so rounding never lifts a check over the bar.
    agreement: Math.floor((agreed / manifest.cases.length) * 1000) / 1000,
    measuredAt: new Date().toISOString(),
    measuredBy: "scripts/turnaround-subject-set.ts",
    labelledSetSha256: sha256(new Uint8Array(await readFile(MANIFEST))),
  };
  console.log(JSON.stringify(entry, null, 2));
  console.log(`qualifies: ${qualifies(entry)}; budget left: $${rb.budgetLeftUsd().toFixed(4)}`);
}

/** Writes every case's four views as rows of `<out>-<n>.png` (12 cases each), free, for a person to check the labels. */
async function preview(out: string): Promise<void> {
  const manifest = await readManifest();
  const sources = new Map<string, Raster>();
  for (const s of manifest.sources) sources.set(s.file, await load(s.file));
  const cell = 128;
  for (let page = 0; page * 12 < manifest.cases.length; page++) {
    const cases = manifest.cases.slice(page * 12, page * 12 + 12);
    const sheet = createRaster(cell * 4, cell * cases.length);
    for (const [row, c] of cases.entries()) {
      const views = await viewsOf(c, sources);
      layoutViews(c.layout ?? SQUARE).forEach((view, i) =>
        paste(sheet, scaleTo(views[view] as Raster, cell, cell), i * cell, row * cell),
      );
      console.log(`page ${page + 1} row ${row + 1}: ${c.id} (${c.alone ? "alone" : c.shows})`);
    }
    await writeFile(`${out}-${page + 1}.png`, encodePng(sheet));
  }
}

const step = process.argv[2];
if (step === "generate") await generate();
else if (step === "measure") await measure();
else if (step === "preview" && process.argv[3]) await preview(process.argv[3]);
else {
  console.error("usage: node scripts/turnaround-subject-set.ts generate|measure|preview <out>");
  process.exitCode = 2;
}
