import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadBible } from "../../src/bible.ts";
import { styleBibleOf } from "../../src/bible-view.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { resolveStyle } from "../../src/style.ts";
import {
  TURNAROUND_FILE,
  TURNAROUND_VIEWS,
  cutTurnaround,
  isTurnaroundRun,
  loadPhotos,
  pickTurnaround,
  planTurnaround,
  readTurnaround,
  runTurnaround,
  turnaroundPrompt,
} from "../../src/turnaround.ts";
import { drawSubject, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const CELL = 96;

/** A 2 x 2 sheet of subject blobs; `edit` may redraw one cell (0..3). */
function sheetOf(edit: (cell: number, raster: Raster) => Raster = (_, r) => r): Raster {
  const sheet = createRaster(CELL * 2, CELL * 2);
  for (let cell = 0; cell < 4; cell++) {
    const drawn = edit(cell, drawSubject(CELL));
    for (let y = 0; y < CELL; y++)
      for (let x = 0; x < CELL; x++) {
        const i = (y * CELL + x) * 4;
        setPixel(sheet, (cell % 2) * CELL + x, Math.floor(cell / 2) * CELL + y, [
          drawn.data[i] as number,
          drawn.data[i + 1] as number,
          drawn.data[i + 2] as number,
          255,
        ]);
      }
  }
  return sheet;
}

const style = resolveStyle(undefined);

test("the prompt names the four views in a 2 x 2 grid and the bible's look", async () => {
  const world = await syntheticWorld();
  const prompt = turnaroundPrompt(world.bible, "fern", 2, 3, 2);
  assert.match(prompt, /2 columns and 2 rows/);
  assert.match(prompt, /front, three-quarter, side, back/);
  assert.match(prompt, /own left side/);
  assert.match(prompt, /Reference images 1 to 2 are photos/);
  assert.match(prompt, /grey adult fox/);
  assert.match(prompt, /Candidate 2 of 3\./);
  for (const colour of world.bible.palette) assert.ok(prompt.includes(colour));
});

test("planTurnaround plans one edit per candidate", () => {
  const plan = planTurnaround(defaultRoutes, 3);
  assert.equal(plan.length, 3);
  assert.deepEqual(new Set(plan.map((p) => p.operation)), new Set(["edit"]));
  assert.equal(plan[0]?.estimatedCostUsd, defaultRoutes.edit.estimatedCostUsd);
  assert.throws(() => planTurnaround(defaultRoutes, 0), /at least 1/);
});

test("a clean sheet is cut into four passing views", () => {
  const cut = cutTurnaround(sheetOf(), style);
  assert.deepEqual(Object.keys(cut.views), [...TURNAROUND_VIEWS]);
  assert.ok(
    cut.reasons.every((r) => r.passed),
    JSON.stringify(cut.reasons),
  );
  assert.ok(cut.reasons.some((r) => r.check === "front:halo"));
  assert.ok(cut.reasons.some((r) => r.check === "back:background"));
});

test("an empty cell rejects the sheet", () => {
  const sheet = sheetOf((cell, r) => (cell === 2 ? createFlat(r) : r));
  const cut = cutTurnaround(sheet, style);
  assert.equal(cut.views.side, undefined);
  assert.ok(cut.reasons.some((r) => !r.passed && /the side cell is empty/.test(r.reason)));
});

test("a figure touching its cell's edge rejects the sheet", () => {
  const sheet = sheetOf((cell, r) => {
    if (cell !== 1) return r;
    for (let y = 20; y < 70; y++) for (let x = 0; x < 40; x++) setPixel(r, x, y, [40, 36, 44, 255]);
    return r;
  });
  const cut = cutTurnaround(sheet, style);
  assert.ok(
    cut.reasons.some((r) => !r.passed && /the three-quarter figure touches/.test(r.reason)),
    JSON.stringify(cut.reasons),
  );
});

function createFlat(r: Raster): Raster {
  for (let y = 0; y < r.height; y++)
    for (let x = 0; x < r.width; x++) setPixel(r, x, y, [245, 243, 238, 255]);
  return r;
}

async function arrange() {
  const world = await syntheticWorld();
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-turn-")));
  const biblePath = await syntheticBibleMd(world);
  const photoPath = join(dir, "private-photo-name.png");
  await writeFile(photoPath, encodePng(drawSubject(64, 3)));
  const sheet = encodePng(sheetOf());
  const provider = new ScriptedProvider({
    vision: () => {
      throw new Error("a turnaround makes no vision call");
    },
    image: () => ({ images: [{ mediaType: "image/png", bytes: sheet }], costUsd: 0.04 }),
  });
  const doc = await loadBible(biblePath);
  const runDir = join(dir, "run-1");
  await mkdir(runDir);
  return { world, dir, doc, photoPath, provider, runDir };
}

test("a matte that leaves a background edge rejects the sheet", () => {
  // A transparent sheet whose front figure keeps a rim of the background colour, opaque.
  const background = [245, 243, 238] as const;
  const sheet = createRaster(256, 256);
  for (let y = 0; y < 256; y++)
    for (let x = 0; x < 256; x++) setPixel(sheet, x, y, [...background, 0]);
  for (let cell = 0; cell < 4; cell++) {
    const ox = (cell % 2) * 128;
    const oy = Math.floor(cell / 2) * 128;
    for (let y = 30; y < 98; y++)
      for (let x = 30; x < 98; x++) {
        const rim = cell === 0 && (y < 32 || y >= 96 || x < 32 || x >= 96);
        setPixel(sheet, ox + x, oy + y, rim ? [...background, 255] : [60, 64, 70, 255]);
      }
  }
  const cut = cutTurnaround(sheet, style);
  const failed = cut.reasons.filter((r) => !r.passed);
  assert.deepEqual(
    failed.map((r) => r.check),
    ["front:halo"],
  );
  assert.match(
    failed[0]!.reason,
    /^front: 268 of 268 edge pixels \(100\.00%\) keep the background colour/,
  );
});

test("a photo the contact sheet cannot show is refused before any edit is paid for", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-turn-webp-"));
  // A well-formed lossless WebP container: a valid reference, but one Assetgrove cannot decode.
  const webp = Buffer.alloc(40);
  webp.write("RIFF", 0);
  webp.writeUInt32LE(webp.length - 8, 4);
  webp.write("WEBPVP8L", 8);
  webp.writeUInt32LE(webp.length - 20, 16);
  webp[20] = 0x2f;
  webp.writeUInt32LE(63 | (63 << 14), 21);
  const path = join(dir, "photo.webp");
  await writeFile(path, webp);
  await assert.rejects(loadPhotos([path]), /cannot be shown on the contact sheet.*PNG or JPEG/);
});

test("a run writes the sheets, views, contact sheet and record, and never the photo's path", async () => {
  const { doc, photoPath, provider, runDir, world } = await arrange();
  const photos = await loadPhotos([photoPath]);
  assert.equal(photos[0]?.path, "photo 1");
  const record = await runTurnaround({
    subject: "fern",
    photos,
    bible: styleBibleOf(doc),
    biblePath: doc.path,
    bibleSha256: doc.hash,
    profile: world.profile,
    routes: defaultRoutes,
    provider,
    capUsd: 1,
    runDir,
    candidates: 2,
  });
  assert.equal(record.candidates.length, 2);
  const first = record.candidates[0];
  assert.ok(first?.passed, JSON.stringify(first?.reasons));
  assert.equal(first.costUsd, 0.04);
  assert.equal(first.calls[0]?.costUsd, 0.04);
  assert.equal(record.spentUsd, 0.08);
  assert.ok(existsSync(join(runDir, "c1", "sheet.png")));
  for (const view of TURNAROUND_VIEWS) assert.ok(existsSync(join(runDir, "c1", `${view}.png`)));
  assert.ok(existsSync(join(runDir, "contact.png")));
  assert.equal(record.contactSheet, "contact.png");
  assert.ok(isTurnaroundRun(runDir));
  const text = await readFile(join(runDir, TURNAROUND_FILE), "utf8");
  assert.ok(!text.includes("private-photo-name"));
  assert.ok(!text.includes(photoPath));
  assert.deepEqual((await readTurnaround(runDir)).photos, [
    { label: "photo 1", sha256: photos[0]?.sha256, mediaType: "image/png" },
  ]);
});

test("pick writes the views, their provenance, the references and the identity lock", async () => {
  const { doc, photoPath, provider, runDir, world } = await arrange();
  const photos = await loadPhotos([photoPath]);
  await runTurnaround({
    subject: "fern",
    photos,
    bible: styleBibleOf(doc),
    biblePath: doc.path,
    bibleSha256: doc.hash,
    profile: world.profile,
    routes: defaultRoutes,
    provider,
    capUsd: 1,
    runDir,
    candidates: 1,
  });
  await assert.rejects(pickTurnaround({ runDir, candidate: "c9" }), /no candidate c9/);
  const picked = await pickTurnaround({ runDir, candidate: "c1" });
  assert.equal(picked.views.length, 4);
  const provenance = JSON.parse(
    await readFile(join(doc.dir, "turnarounds/fern/front.provenance.json"), "utf8"),
  ) as { photos: { sha256: string }[]; run: string; candidate: string };
  assert.equal(provenance.photos[0]?.sha256, photos[0]?.sha256);
  assert.equal(provenance.candidate, "c1");

  const reloaded = await loadBible(doc.path);
  const anchors = reloaded.data.anchors.positive.filter(
    (a) => a.subject === "fern" && a.path.startsWith("turnarounds/fern/"),
  );
  assert.deepEqual(
    anchors.map((a) => a.view),
    ["front", "three-quarter", "left", "back"],
  );
  assert.equal(reloaded.data.identities["fern"]?.turnaround, "turnarounds/fern/three-quarter.png");
  assert.equal(reloaded.data.identities["fern"]?.approved, true);
  const refs = styleBibleOf(reloaded).references.filter((r) => r.subject === "fern");
  for (const view of TURNAROUND_VIEWS)
    assert.ok(refs.some((r) => r.path === `turnarounds/fern/${view}.png`));

  // Picking again replaces the subject's turnaround references rather than doubling them.
  await pickTurnaround({ runDir, candidate: "c1" });
  const again = await loadBible(doc.path);
  assert.equal(
    again.data.anchors.positive.filter((a) => a.path.startsWith("turnarounds/fern/")).length,
    4,
  );
});
