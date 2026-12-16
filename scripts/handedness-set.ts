/**
 * The labelled set the `handedness` check (version 2, src/animation/handedness.ts, #820) is
 * measured on, and its measurement. Made-up, neutral characters, each with one-sided features.
 *
 * - `node scripts/handedness-set.ts generate` draws, for every character with no file yet, its
 *   locked turnaround and a sheet of four walking views (facing the viewer, its left, away, its
 *   right): two `still` calls each through the real checks' spend controls (test/real/budget.ts).
 *   Each is stored at 512 px under bench/handedness/ and its sha256 written into `set.json`.
 * - `node scripts/handedness-set.ts preview <dir>` is free: each views sheet cut into the four views
 *   the measurement judges, to label. A person writes, per view and feature, the side of the
 *   character's own body the feature is drawn on (`left`, `right`) or `hidden`, into `set.json`.
 * - `node scripts/handedness-set.ts measure` judges every labelled view whose feature shows, and its
 *   horizontal flip (which puts the feature on the other side), `REPEATS` times each with the
 *   product's own decision (`judgeHandedness` on the `handedness` route), against the character's
 *   turnaround and locked side. A view drawn on the locked side should pass and its flip fail, or
 *   the other way round when the sheet drew the feature on the wrong side. It prints the stability
 *   entry and writes the per-case answers to bench/handedness/results.json; it writes nothing under
 *   src/.
 *
 * `measure --decider <id>` judges on another gateway decision model and writes its answers beside the
 * default's, to `results-<id as a slug>.json`.
 *
 * Needs VERCEL_AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint (a relay). The real
 * checks' ledger (`ASSETGROVE_REAL_LEDGER`) counts every call; point it at a directory that outlives the run.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { flipRaster, judgeHandedness } from "../src/animation/handedness.ts";
import type { SidedFeature } from "../src/animation/handedness.ts";
import { createRaster, decodeImage, decodePng, encodePng } from "../src/image/raster.ts";
import type { Raster } from "../src/image/raster.ts";
import { resampleTo } from "../src/image/resample.ts";
import { HANDEDNESS_CHECK, qualifies } from "../src/qa/stability.ts";
import type { StabilityEntry } from "../src/qa/stability.ts";
import { sha256 } from "../src/request.ts";
import { defaultRoutes, GATEWAY_MODEL_ROUTES } from "../src/routes.ts";
import type { Routes } from "../src/routes.ts";
import type { LoadedReference } from "../src/types.ts";
import { realBudget } from "../test/real/budget.ts";
import { requireFetched } from "./lfs-fetched.ts";
import { deciderRoutes, takeDecider } from "./sample-model.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { decider: DECIDER, args: ARGS } = takeDecider(process.argv.slice(2));
const SET_DIR = join(ROOT, "bench/handedness");
const MANIFEST = join(SET_DIR, "set.json");
const RESULTS = join(SET_DIR, "results.json");
const SIDE = 512;
const REPEATS = 3;
const BUDGET_USD = 3;
/** The still route's model's upper bound per image at its default quality ($0.024 measured, #820). */
const IMAGE_ESTIMATE_USD = 0.03;
/** The four views of a views sheet, left to right. */
const VIEWS = ["south", "west", "north", "east"] as const;
type Side = "left" | "right" | "hidden";

interface Character {
  id: string;
  description: string;
  sided: SidedFeature[];
  turnaround?: { file: string; sha256: string };
  views?: { file: string; sha256: string };
  /** Per view (VIEWS order), per feature: the side of the character's own body it is drawn on. */
  labels?: Record<string, Record<string, Side>>;
}

interface Manifest {
  characters: Character[];
}

const readManifest = async (): Promise<Manifest> =>
  JSON.parse(await readFile(MANIFEST, "utf8")) as Manifest;
const writeManifest = (m: Manifest) => writeFile(MANIFEST, `${JSON.stringify(m, null, 2)}\n`);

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

const turnaroundPrompt = (c: Character) =>
  `A character turnaround sheet of ${c.description}: four full-body views side by side (front, three-quarter, side, back), the same figure in each, standing, on a plain light grey background. Flat-shaded game sprite style, no text.`;
const viewsPrompt = (c: Character) =>
  `Four full-body walking frames of ${c.description}, side by side in four equal columns on a plain light grey background, one figure in each column: walking towards the viewer, walking to the left of the picture, walking away from the viewer, walking to the right of the picture. Flat-shaded game sprite style, no text.`;

function scaled(r: Raster): Raster {
  const scale = SIDE / Math.max(r.width, r.height);
  const width = Math.round(r.width * scale);
  const height = Math.round(r.height * scale);
  return resampleTo(r, scale, { x: 0, y: 0 }, { width, height }, "antialiased");
}

async function generate(): Promise<void> {
  const manifest = await readManifest();
  const jobs = manifest.characters.flatMap((c) =>
    (["turnaround", "views"] as const)
      .filter((k) => !c[k] || !existsSync(join(SET_DIR, (c[k] as { file: string }).file)))
      .map((k) => ({ c, k })),
  );
  console.log(`${jobs.length} image(s) to generate`);
  if (jobs.length === 0) return;
  const rb = budgetFor();
  const gateway = rb.provider("vercel-ai-gateway");
  // The still route's model, at the upper bound the fill-facings bench measured it under ($0.024).
  const each = IMAGE_ESTIMATE_USD;
  const routes: Routes = {
    ...defaultRoutes,
    still: { ...GATEWAY_MODEL_ROUTES["openai/gpt-image-2"]!, estimatedCostUsd: each },
  };
  const { caller } = rb.caller(gateway, jobs.length * each * 1.5, "handedness set", routes);
  for (const { c, k } of jobs) {
    const prompt = k === "turnaround" ? turnaroundPrompt(c) : viewsPrompt(c);
    const image = await rb.cleared("handedness set", () => caller.image("still", prompt, []));
    const stored = encodePng(scaled(decodeImage(image.bytes)));
    const file = `${c.id}-${k}.png`;
    await writeFile(join(SET_DIR, file), stored);
    c[k] = { file, sha256: sha256(stored) };
    await writeManifest(manifest);
    console.log(`generated ${file}`);
  }
  console.log(`budget left: $${rb.budgetLeftUsd().toFixed(4)}`);
}

async function loaded(file: { file: string; sha256: string }): Promise<Uint8Array> {
  const bytes = new Uint8Array(await readFile(join(SET_DIR, file.file)));
  if (sha256(bytes) !== file.sha256) throw new Error(`${file.file} does not match its sha256`);
  return bytes;
}

/** The views sheet cut into its four equal columns, VIEWS order. */
function columns(sheet: Raster): Raster[] {
  const w = Math.floor(sheet.width / VIEWS.length);
  return VIEWS.map((_, i) => {
    const out = createRaster(w, sheet.height);
    for (let y = 0; y < sheet.height; y++)
      for (let x = 0; x < w; x++) {
        const from = (y * sheet.width + i * w + x) * 4;
        out.data.set(sheet.data.subarray(from, from + 4), (y * w + x) * 4);
      }
    return out;
  });
}

async function preview(out: string): Promise<void> {
  requireFetched("bench/handedness");
  await mkdir(out, { recursive: true });
  for (const c of (await readManifest()).characters) {
    if (!c.views) continue;
    const cut = columns(decodePng(await loaded(c.views)));
    for (const [i, r] of cut.entries())
      await writeFile(join(out, `${c.id}-${VIEWS[i]}.png`), encodePng(r));
  }
  console.log(`views written to ${out}`);
}

interface Case {
  id: string;
  character: Character;
  facing: string;
  feature: SidedFeature;
  candidate: Raster;
  /** Whether the candidate shows the feature on the locked side. */
  shouldPass: boolean;
}

async function casesOf(manifest: Manifest): Promise<Case[]> {
  const cases: Case[] = [];
  for (const c of manifest.characters) {
    if (!c.views || !c.labels) continue;
    const cut = columns(decodePng(await loaded(c.views)));
    for (const [i, facing] of VIEWS.entries())
      for (const feature of c.sided) {
        const seen = c.labels[facing]?.[feature.feature];
        if (seen === undefined || seen === "hidden") continue;
        const view = cut[i] as Raster;
        const right = seen === feature.side;
        // The flip of a view faces the mirrored direction, with the feature on the other side.
        const flipped = facing === "west" ? "east" : facing === "east" ? "west" : facing;
        const name = feature.feature.replaceAll(" ", "-");
        cases.push(
          {
            id: `${c.id}/${facing}/${name}`,
            character: c,
            facing,
            feature,
            candidate: view,
            shouldPass: right,
          },
          {
            id: `${c.id}/${facing}-flipped/${name}`,
            character: c,
            facing: flipped,
            feature,
            candidate: flipRaster(view),
            shouldPass: !right,
          },
        );
      }
  }
  return cases;
}

async function measure(): Promise<void> {
  requireFetched("bench/handedness");
  const manifest = await readManifest();
  const cases = await casesOf(manifest);
  const routes = deciderRoutes(DECIDER, "handedness");
  const route = routes["handedness"] as Routes[string];
  const rb = budgetFor();
  const gateway = rb.provider("vercel-ai-gateway");
  const forecast = cases.length * REPEATS * route.estimatedCostUsd;
  const { caller } = rb.caller(gateway, forecast, "handedness measure", routes);
  const turnarounds = new Map<string, LoadedReference>();
  for (const c of manifest.characters) {
    if (!c.turnaround) continue;
    const bytes = await loaded(c.turnaround);
    turnarounds.set(c.id, {
      role: "identity:approved-turnaround",
      path: c.turnaround.file,
      mediaType: "image/png",
      bytes,
      sha256: c.turnaround.sha256,
    });
  }
  let agreed = 0;
  let falsePasses = 0;
  let falseFails = 0;
  const record: Array<{ id: string; shouldPass: boolean; verdicts: boolean[]; reasons: string[] }> =
    [];
  for (const k of cases) {
    const verdicts: boolean[] = [];
    const reasons: string[] = [];
    for (let r = 0; r < REPEATS; r++) {
      const [reason] = await rb.cleared("handedness measure", () =>
        judgeHandedness(caller, {
          subject: k.character.id,
          facing: k.facing,
          turnaround: turnarounds.get(k.character.id) as LoadedReference,
          candidate: k.candidate,
          features: [k.feature],
        }),
      );
      verdicts.push(reason?.passed === true);
      reasons.push(reason?.reason ?? "");
    }
    console.log(`${k.id}: ${verdicts.join(" ")} (should ${k.shouldPass ? "pass" : "fail"})`);
    record.push({ id: k.id, shouldPass: k.shouldPass, verdicts, reasons });
    if (verdicts.every((v) => v === verdicts[0])) agreed++;
    // A case counts as wrong when any repeat gave the wrong verdict.
    if (verdicts.some((v) => v !== k.shouldPass)) {
      if (k.shouldPass) falseFails++;
      else falsePasses++;
    }
  }
  const passCases = cases.filter((c) => c.shouldPass).length;
  const entry: StabilityEntry = {
    checkId: HANDEDNESS_CHECK.id,
    version: HANDEDNESS_CHECK.version,
    model: route.model,
    cases: cases.length,
    passCases,
    failCases: cases.length - passCases,
    falsePasses,
    falseFails,
    repeats: REPEATS,
    // Rounded down, so rounding never lifts a check over the bar.
    agreement: Math.floor((agreed / Math.max(1, cases.length)) * 1000) / 1000,
    measuredAt: new Date().toISOString(),
    measuredBy: "scripts/handedness-set.ts",
    labelledSetSha256: sha256(new Uint8Array(await readFile(MANIFEST))),
  };
  const spent = rb.ledger.status().limits.find((l) => l.limit === "work-item");
  // Another decider's answers go beside the default's, never over them.
  const results = DECIDER
    ? RESULTS.replace(/\.json$/, `-${DECIDER.replace(/\W+/g, "-")}.json`)
    : RESULTS;
  await writeFile(
    results,
    `${JSON.stringify({ entry, qualifies: qualifies(entry), cases: record }, null, 2)}\n`,
  );
  console.log(JSON.stringify(entry, null, 2));
  console.log(
    `qualifies: ${qualifies(entry)}; ledger spent: $${(spent?.spentUsd ?? 0).toFixed(4)}; budget left: $${rb.budgetLeftUsd().toFixed(4)}`,
  );
}

const [step, arg] = ARGS;
if (step === "generate") await generate();
else if (step === "preview") await preview(arg ?? join(process.env["TMPDIR"] ?? ".", "handedness"));
else if (step === "measure") await measure();
else
  throw new Error(
    "usage: node scripts/handedness-set.ts generate | preview <dir> | measure [--decider <id>]",
  );
