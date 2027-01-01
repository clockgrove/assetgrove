/** Shared by the request-change tests: a project holding a picked asset and a provider script. */
import { approve } from "./env.ts";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunContext } from "../../src/commands/types.ts";
import type { ConfirmPort } from "../../src/confirm/prompt.ts";
import { writeToTarget } from "../../src/handoff.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { loadSettings } from "../../src/settings.ts";
import type { AssetSpec, Provenance, TargetProfile } from "../../src/types.ts";
import { gitTarget } from "./git.ts";
import { libraryProfile } from "./library.ts";

const RASTER = new URL("../../src/image/raster.ts", import.meta.url).href;
const OVERLAP = new URL("./overlap.ts", import.meta.url).href;

export const syntheticProvenance: Provenance = {
  digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
  generator: "still",
  route: "scripted",
  models: ["model-a"],
  prompt: "a lamp",
  parameters: {},
  requestIds: [],
  referenceHashes: [],
  bibleVersion: "synthetic-1",
  license: "MIT",
  providerTerms: [],
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:01.000Z",
  costUsd: 0,
  calls: [],
};

/** Four 32 px frames, each a figure on a transparent background, in `rgb` or a shade per frame. */
export function walkStrip(rgb?: number[]) {
  const strip = createRaster(128, 32);
  for (let i = 0; i < 4; i++)
    for (let y = 12; y < 30; y++)
      for (let x = i * 32 + 10; x < i * 32 + 20; x++)
        setPixel(strip, x, y, [...(rgb ?? [60 + i * 30, 90, 140]), 255]);
  return strip;
}

export function flat(w: number, h: number, rgb = [90, 120, 160]) {
  const r = createRaster(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) setPixel(r, x, y, [...rgb, 255]);
  return r;
}

/**
 * A project with a picked asset `lamp` (version 1 from run r1) and the run that made it, under
 * `options.profile` (default the library profile), its candidate's provenance with `parameters`.
 */
export async function project(
  spec: AssetSpec = { kind: "still", assetId: "lamp" },
  media = flat(40, 40),
  options: { profile?: TargetProfile; parameters?: Record<string, unknown> } = {},
) {
  const dir = gitTarget(await mkdtemp(join(tmpdir(), "assetgrove-request-change-")));
  const profile: TargetProfile = options.profile ?? libraryProfile();
  const provenance = { ...syntheticProvenance, parameters: options.parameters ?? {} };
  const handoff = {
    profile,
    spec,
    bibleVersion: "synthetic-1",
    output: { bytes: encodePng(media), mediaType: "image/png", extension: "png", fields: {} },
    provenance,
    run: { runId: "r1", candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" },
    targetDir: dir,
  };
  const result = await writeToTarget(handoff);
  const runs = join(dir, ".assetgrove/runs");
  await mkdir(join(runs, "r1"), { recursive: true });
  await writeFile(
    join(runs, "r1", "run.json"),
    JSON.stringify({
      runId: "r1",
      createdAt: "2026-01-01T00:00:00.000Z",
      spec,
      specDir: dir,
      profile,
      bibleVersion: "synthetic-1",
      candidates: [{ id: "c1", fields: {}, provenance, mediaType: "image/png", extension: "png" }],
    }),
  );
  const id = readdirSync(join(dir, "assets")).find((f) => f.endsWith(".review.json"))!;
  const card = join(dir, "assets", id.replace(/\.review\.json$/, ".md"));
  const review = join(dir, "assets", id);
  return { dir, card, review, runs, handoff, result };
}

const SCRIPT = `import { appendFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const data = JSON.parse(readFileSync(import.meta.filename + ".json", "utf8"));
const [{ decodeImage, encodePng, setPixel }, { hold }] = await Promise.all([import(data.raster), import(data.overlap)]);
const paint = (r) => {
  const mask = r.mask ? createHash("sha256").update(r.mask.bytes).digest("hex") : null;
  appendFileSync(import.meta.filename + ".events", JSON.stringify({ prompt: r.prompt, references: r.references.length, mask }) + "\\n");
  if (data.reply) return { images: [{ mediaType: "image/png", bytes: Buffer.from(data.reply, "base64") }] };
  const image = decodeImage(r.references[0].bytes);
  const start = data.inset ? 1 : 0;
  for (let y = start; y < 10; y++) for (let x = start; x < 10; x++) setPixel(image, x, y, [250, 10, 10, 255]);
  for (let i = 0; i < (data.outside ?? 0); i++) setPixel(image, image.width - 1 - (i % 20), image.height - 1 - Math.floor(i / 20), [0, 250, 0, 255]);
  return { images: [{ mediaType: "image/png", bytes: encodePng(image) }] };
};
export default {
  paid: true,
  outputChecked: data.outputChecked,
  ...(data.mask === false && { capabilities: ["image", "edit", "vision", "decide"] }),
  image: data.held ? hold(paint) : paint,
  vision: () => ({ text: "ok" }),
  decide: () => ({ answer: { type: "choice", choice: "area" }, costUsd: 0.001 }),
  promptPolicy: () => ({ answer: { type: "boolean", probability: 0 } }),
  ...("template" in data && { motionTemplate: () => ({ answer: { type: "choice", choice: data.template }, costUsd: 0.001 }) }),
};`;

/**
 * A provider script that logs each image call (prompt, mask hash, reference count) and answers
 * with the current version (reference 1) painted red in its top-left 10×10 corner, plus `outside`
 * painted pixels at the bottom right. With `held`, its image calls wait on `overlap` (./overlap.ts).
 * Its text is the fixed SCRIPT, which reads these options from `<module>.json` beside it.
 */
export async function script(
  dir: string,
  options: {
    mask?: boolean;
    outside?: number;
    template?: string;
    held?: boolean;
    inset?: boolean;
    reply?: string;
    outputChecked?: boolean;
  } = {},
) {
  const path = join(dir, `script-${options.mask === false ? "plain" : "mask"}.mjs`);
  const events = `${path}.events`;
  await writeFile(`${path}.json`, JSON.stringify({ ...options, raster: RASTER, overlap: OVERLAP }));
  await writeFile(path, SCRIPT);
  approve(path);
  const calls = async (): Promise<
    Array<{ prompt: string; references: number; mask: string | null }>
  > =>
    existsSync(events)
      ? (await readFile(events, "utf8"))
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  return { path, calls };
}

export const context = (prompt?: ConfirmPort): RunContext => ({
  settings: loadSettings(),
  log: () => {},
  ...(prompt && { prompt }),
});

export async function inProject<T>(dir: string, body: () => Promise<T>): Promise<T> {
  const before = process.cwd();
  process.chdir(dir);
  try {
    return await body();
  } finally {
    process.chdir(before);
  }
}
