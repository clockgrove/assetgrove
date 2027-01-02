import { painted } from "../fixtures/turnaround-ground.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { loadBible } from "../../src/bible.ts";
import { styleBibleOf } from "../../src/bible-view.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import type { ImageRequest } from "../../src/gateway/provider.ts";
import { createRaster, encodePng, getPixel, setPixel } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { GATEWAY_DEFAULT_ROUTES, defaultRoutes, resolveRoutes } from "../../src/routes.ts";
import type { StabilityEntry } from "../../src/qa/stability.ts";
import { pushRun } from "../../src/runs/archive.ts";
import { inventory } from "../../src/runs/inventory.ts";
import { EMPTY_STORAGE, resolveRunStores } from "../../src/storage.ts";
import { withRunScope } from "../../src/runs/journal.ts";
import { resolveStyle } from "../../src/style.ts";
import {
  NOT_SUBJECT_CHECK,
  TURNAROUND_FILE,
  TURNAROUND_VIEWS,
  cutTurnaround,
  isFlatSubject,
  isTurnaroundRun,
  loadPhotos,
  pickTurnaround,
  planTurnaround,
  readTurnaround,
  runTurnaround,
  turnaroundLayout,
  turnaroundPrompt,
} from "../../src/turnaround.ts";
import { overlapPeak } from "../fixtures/overlap.ts";
import { drawSubject, sheetOf, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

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

test("planTurnaround plans one sheet per candidate and one subject decision per view", () => {
  const plan = planTurnaround(defaultRoutes, 3);
  assert.equal(plan.length, 18);
  assert.deepEqual(
    plan.map((p) => p.operation),
    [
      ...Array(3).fill("turnaround"),
      ...Array(12).fill("turnaround-subject"),
      ...Array(3).fill("vision"),
    ],
  );
  assert.equal(plan[0]?.estimatedCostUsd, defaultRoutes["turnaround"]?.estimatedCostUsd);
  assert.throws(() => planTurnaround(defaultRoutes, 0), /at least 1/);
});

test("wide and square sheets share a tier while exact pixels scale the planned cost", () => {
  const square = defaultRoutes["turnaround"]!;
  const wide = turnaroundLayout({ widthM: 3, depthM: 2, heightM: 2 });
  assert.equal(wide.size, "1536x1024");
  const plan = planTurnaround(defaultRoutes, 2, wide);
  const sheet = plan.find((p) => p.operation === "turnaround")!;
  assert.equal(sheet.estimatedCostUsd, square.estimatedCostUsd);
  // Nano Banana 3: the worst case at the wide size's tier, 2K.
  assert.equal(sheet.estimatedCostUsd, 0.147648);
  // A route priced by area: its bound scaled by the larger size's pixel count.
  const area = {
    ...square,
    imageModel: undefined,
    size: "1024x1024",
    model: "vendor/area-priced-image",
    estimatedCostUsd: 0.1,
  };
  const scaled = planTurnaround({ ...defaultRoutes, turnaround: area }, 1, wide)[0]!;
  assert.equal(scaled.estimatedCostUsd, 0.15);
  const subject = plan.find((p) => p.operation === "turnaround-subject")!;
  assert.equal(subject.estimatedCostUsd, defaultRoutes["turnaround-subject"]?.estimatedCostUsd);
  // A square layout at the route's own size keeps the route's bound.
  assert.equal(
    planTurnaround(defaultRoutes, 1, turnaroundLayout({ widthM: 1, depthM: 1, heightM: 1 }))[0]
      ?.estimatedCostUsd,
    square.estimatedCostUsd,
  );
});

test("turnaround has its own route: a redrawing model by default, a settings route overrides it, edit keeps its own", () => {
  const providers = [
    {
      id: "gateway",
      adapter: {
        id: "vercel-ai-gateway",
        capabilities: ["image", "edit", "vision", "decide"],
        defaultRoutes: GATEWAY_DEFAULT_ROUTES,
      },
    },
  ];
  const routes = resolveRoutes({ roles: {}, routes: {} }, providers);
  assert.equal(routes["turnaround"]?.model, "google/gemini-nano-banana-3");
  assert.equal(routes.edit.model, "google/gemini-nano-banana-3");
  const overridden = resolveRoutes(
    {
      roles: {},
      routes: {
        turnaround: {
          provider: "gateway",
          model: "google/gemini-3-pro-image",
          estimatedCostUsd: 0.2,
        },
      },
    },
    providers,
  );
  assert.equal(overridden["turnaround"]?.model, "google/gemini-3-pro-image");
  assert.equal(overridden.edit.model, "google/gemini-nano-banana-3");
});

test("a prop's prompt asks for it alone and leaves out the notes scoped to characters", async () => {
  const world = await syntheticWorld();
  const doc = await loadBible(
    await syntheticBibleMd(world, (b) => {
      b.subjects = { ...b.subjects, den: { description: "a wooden fox den", kind: "prop" } };
    }),
  );
  const bible = styleBibleOf(doc);
  const characterNotes = bible.characterNotes ?? [];
  assert.ok(characterNotes.length > 0);
  const prop = turnaroundPrompt(bible, "den", 1, 1, 1);
  const character = turnaroundPrompt(bible, "fern", 1, 1, 1);
  for (const note of characterNotes) {
    assert.ok(!prop.includes(note));
    assert.ok(character.includes(note));
  }
  for (const note of (bible.notes ?? []).filter((n) => !characterNotes.includes(n)))
    assert.ok(prop.includes(note));
  for (const left of ["no other animals", "no people", "no ground", "no sky"])
    assert.ok(prop.includes(left));
});

test("a very wide subject gets the 2 x 2 sheet of 3:2 cells, its figures fitted inside their margins", async () => {
  const { photoPath, runDir, world } = await arrange();
  // Aspect 2.5: the 2.0 x 0.8 x 0.8 m bench of the live sample.
  const bounds = { widthM: 2, heightM: 0.8, depthM: 0.8 };
  const doc = await loadBible(
    await syntheticBibleMd(world, (b) => {
      b.subjects = { ...b.subjects, bench: { description: "a bench", kind: "prop", bounds } };
    }),
  );
  assert.equal(turnaroundLayout({ widthM: 1.5, heightM: 1, depthM: 1 }).size, "1536x1024");
  assert.deepEqual(turnaroundLayout(undefined), { columns: 2, rows: 2 });
  // Four 96 x 64 cells, each holding a 2.5:1 figure inside its margin.
  const sheet = createFlat(createRaster(192, 128));
  for (let cell = 0; cell < 4; cell++)
    for (let y = 17; y < 47; y++)
      for (let x = 10; x < 86; x++)
        setPixel(sheet, (cell % 2) * 96 + x, Math.floor(cell / 2) * 64 + y, [40, 36, 44, 255]);
  const requests: ImageRequest[] = [];
  const provider = new ScriptedProvider({
    vision: () => ({ text: JSON.stringify({ facing: TURNAROUND_VIEWS, items: [] }), costUsd: 0 }),
    image: (request) => {
      requests.push(request);
      return {
        images: [{ mediaType: "image/png", bytes: painted(request.prompt, sheet) }],
        costUsd: 0.04,
      };
    },
    turnaroundSubject: () => ({ answer: { type: "choice", choice: "alone" }, costUsd: 0 }),
  });
  const record = await runTurnaround({
    subject: "bench",
    photos: await loadPhotos([photoPath]),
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
  assert.deepEqual(record.layout, { columns: 2, rows: 2, size: "1536x1024" });
  assert.equal(requests[0]?.size, "1536x1024");
  // The same cell sentence as every layout: 7 of 9 passed live with it, 4 of 9 with the ratio.
  assert.deepEqual(requests[0]?.providerOptions?.["google"]?.["responseFormat"], [
    { type: "image", background: "transparent" },
  ]);
  assert.doesNotMatch(requests[0]!.prompt, /uniform #[a-f0-9]{6} background/i);
  assert.ok(!record.candidates[0]!.reasons.some((r) => r.check.includes("ground-")));
  assert.match(requests[0]?.prompt ?? "", /fit the whole subject to that shape/);
  assert.doesNotMatch(requests[0]?.prompt ?? "", /2\.5:1/);
  // Nano Banana 3 draws at its 2K tier, not at 1536 x 1024: the grid as shares of the sheet.
  assert.match(
    requests[0]?.prompt ?? "",
    /borders between cells at 50% of its width, 50% of its height\. Keep each figure inside the central 80% of its own cell/,
  );
  assert.doesNotMatch(requests[0]?.prompt ?? "", /1536 x 1024|x = 768/);
  // A route that draws the size's own pixels (gpt-image-2) keeps the exact coordinates.
  const exact = turnaroundPrompt(styleBibleOf(doc), "bench", 1, 1, 1);
  assert.match(exact, /The sheet is 1536 x 1024 px; each cell is exactly 768 x 512 px/);
  assert.match(exact, /x = 768, y = 512 px/);
  assert.ok(record.candidates[0]?.passed, JSON.stringify(record.candidates[0]?.reasons));
  const picked = await pickTurnaround({ runDir, candidate: "c1" });
  assert.equal(picked.views.length, 4);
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
  const provider = new ScriptedProvider({
    vision: () => ({ text: JSON.stringify({ facing: TURNAROUND_VIEWS, items: [] }), costUsd: 0 }),
    image: ({ prompt }) => ({
      images: [{ mediaType: "image/png", bytes: painted(prompt, sheetOf()) }],
      costUsd: 0.04,
    }),
  });
  const doc = await loadBible(biblePath);
  const runDir = join(dir, "run-1");
  await mkdir(runDir);
  return { world, dir, doc, photoPath, provider, runDir };
}

test("opaque turnaround candidates share a ground chosen from the photos and palette", async () => {
  const { doc, photoPath, provider, runDir, world } = await arrange();
  const record = await runTurnaround({
    subject: "fern",
    photos: await loadPhotos([photoPath]),
    bible: { ...styleBibleOf(doc), palette: ["#ffffff"] },
    biblePath: doc.path,
    bibleSha256: doc.hash,
    profile: world.profile,
    routes: { ...defaultRoutes, turnaround: { ...defaultRoutes.turnaround!, nativeAlpha: false } },
    provider,
    capUsd: 1,
    runDir,
    candidates: 2,
  });
  for (const candidate of record.candidates) {
    const prompt = candidate.calls[0]!.prompt;
    assert.equal(prompt.split("#00FF00").length, 2);
    assert.ok(!prompt.includes("plain background") && !prompt.includes("light background"));
  }
});

test("a turnaround sheet whose provider reports or returns other settings than asked fails output-settings on its candidate", async () => {
  const { doc, photoPath, runDir, world } = await arrange();
  const record = await runTurnaround({
    subject: "fern",
    photos: await loadPhotos([photoPath]),
    bible: styleBibleOf(doc),
    biblePath: doc.path,
    bibleSha256: doc.hash,
    profile: world.profile,
    routes: {
      ...defaultRoutes,
      // A route that asks a size and a quality: Nano Banana 3 takes no quality option.
      turnaround: {
        ...defaultRoutes["turnaround"]!,
        model: "vendor/quality-image",
        imageModel: undefined,
        size: "1024x1024",
        providerOptions: { vendor: { quality: "high" } },
      },
    },
    provider: new ScriptedProvider({
      outputChecked: true,
      vision: () => ({ text: "" }),
      image: ({ prompt }) => ({
        images: [{ mediaType: "image/png", bytes: painted(prompt, sheetOf()) }],
        reported: { quality: "low" },
      }),
    }),
    capUsd: 1,
    runDir,
    candidates: 1,
  });
  const candidate = record.candidates[0];
  const reason = candidate?.reasons.find((r) => r.check === "output-settings");
  assert.equal(candidate?.passed, false);
  assert.deepEqual([reason?.passed, reason?.source], [false, "deterministic"]);
  assert.match(
    reason?.reason ?? "",
    /1024x1024.*192x192.*quality asked high, provider reported low/,
  );
  const mismatches = candidate?.calls[0]?.output?.mismatches;
  assert.deepEqual(
    mismatches?.map((m) => [m.setting, m.asked, m.returned]),
    [
      ["size", "1024x1024", "192x192"],
      ["quality", "high", "low"],
    ],
  );
});

test("transparent turnaround keeps near-black outlines in every view without ground checks", () => {
  const sheet = createRaster(256, 256);
  for (let cell = 0; cell < 4; cell++) {
    const ox = (cell % 2) * 128;
    const oy = Math.floor(cell / 2) * 128;
    for (let y = 30; y < 98; y++)
      for (let x = 30; x < 98; x++) {
        const rim = y < 32 || y >= 96 || x < 32 || x >= 96;
        setPixel(sheet, ox + x, oy + y, rim ? [3, 4, 5, 255] : [60, 64, 70, 255]);
      }
  }
  const cut = cutTurnaround(sheet, style, { ground: "#00ff00" });
  assert.deepEqual(Object.keys(cut.views), [...TURNAROUND_VIEWS]);
  assert.ok(
    cut.reasons.every(
      (r) => r.passed && !/:(halo|background|ground-colour|ground-overlap)$/.test(r.check),
    ),
  );
  for (const view of Object.values(cut.views))
    assert.deepEqual(getPixel(view, 4, 4), [3, 4, 5, 255]);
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

test("turnaround checkpoints each complete set of views before the contact sheet", async () => {
  const { doc, photoPath, provider, runDir, world } = await arrange();
  const counts: number[] = [];
  await withRunScope(
    {
      async checkpoint(file) {
        if (file !== TURNAROUND_FILE) return;
        const record = await readTurnaround(runDir);
        if (record.contactSheet) return;
        counts.push(record.candidates.length);
        for (const c of record.candidates) {
          assert.deepEqual(Object.keys(c.views), TURNAROUND_VIEWS);
          for (const view of Object.values(c.views)) assert.ok(existsSync(join(runDir, view.file)));
        }
      },
    },
    async () =>
      runTurnaround({
        subject: "fern",
        photos: await loadPhotos([photoPath]),
        bible: styleBibleOf(doc),
        biblePath: doc.path,
        bibleSha256: doc.hash,
        profile: world.profile,
        routes: defaultRoutes,
        provider,
        capUsd: 1,
        runDir,
        candidates: 2,
      }),
  );
  assert.deepEqual(counts, [1, 2]);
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

test("a manual push after a turnaround pick reports the archived selection", async () => {
  const { doc, photoPath, provider, dir, world } = await arrange();
  const runId = "r-0123456789abcdef";
  const runDir = join(dir, runId);
  await mkdir(runDir);
  await writeFile(join(runDir, "run.json"), JSON.stringify({ runId }));
  await runTurnaround({
    subject: "fern",
    photos: await loadPhotos([photoPath]),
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
  const settings = {
    ...EMPTY_STORAGE,
    runs: { use: "archive" },
    stores: {
      archive: {
        uri: pathToFileURL(join(dir, "archive")).href,
        auth: { kind: "local" as const },
        access: "read-write" as const,
      },
    },
  };
  const options = { settings, stateDir: join(dir, "state"), targetDir: doc.dir };
  const stores = resolveRunStores(settings, options.stateDir, options.targetDir, runId);
  await pushRun(runDir, stores);
  assert.equal((await inventory(options)).runs[0]?.summary.picked, false);
  await pickTurnaround({ runDir, candidate: "c1" });
  await pushRun(runDir, stores);
  assert.equal((await inventory(options)).runs[0]?.summary.picked, true);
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

test("turnaround:not-subject rejects a candidate once its check qualifies", async () => {
  const { doc, photoPath, runDir, world } = await arrange();
  const provider = new ScriptedProvider({
    vision: () => ({ text: JSON.stringify({ facing: TURNAROUND_VIEWS, items: [] }), costUsd: 0 }),
    image: ({ prompt }) => ({
      images: [{ mediaType: "image/png", bytes: painted(prompt, sheetOf()) }],
      costUsd: 0.04,
    }),
    turnaroundSubject: () => ({ answer: { type: "choice", choice: "animal" }, costUsd: 0 }),
  });
  const entry: StabilityEntry = {
    checkId: NOT_SUBJECT_CHECK,
    version: "2",
    model: defaultRoutes["turnaround-subject"]!.model,
    cases: 30,
    passCases: 15,
    failCases: 15,
    falsePasses: 0,
    falseFails: 0,
    repeats: 3,
    agreement: 1,
    measuredAt: "2026-11-29T00:00:00.000Z",
    measuredBy: "test",
    labelledSetSha256: "0".repeat(64),
  };
  const record = await runTurnaround({
    subject: "fern",
    photos: await loadPhotos([photoPath]),
    bible: styleBibleOf(doc),
    biblePath: doc.path,
    bibleSha256: doc.hash,
    profile: world.profile,
    routes: defaultRoutes,
    provider,
    capUsd: 1,
    runDir,
    candidates: 1,
    stability: [entry],
  });
  const [candidate] = record.candidates;
  assert.equal(candidate?.passed, false);
  const reason = candidate.reasons.find((r) => r.check === NOT_SUBJECT_CHECK);
  assert.equal(reason?.passed, false);
  assert.equal(reason.shadow, undefined);
  assert.ok(reason.reason.includes("front"));
  assert.deepEqual(record.filtering, [
    { check: NOT_SUBJECT_CHECK, state: "filtering" },
    { check: "turnaround:views", state: "advisory", cause: "no-entry" },
  ]);
});

test("a flat subject gets a three-view sheet in three cells, and its lock takes those three", async () => {
  const { photoPath, runDir, world } = await arrange();
  const bounds = { widthM: 2.4, heightM: 1.2, depthM: 0.1 };
  const doc = await loadBible(
    await syntheticBibleMd(world, (b) => {
      b.subjects = { ...b.subjects, slab: { description: "a stone slab", kind: "prop", bounds } };
    }),
  );
  const layout = turnaroundLayout(bounds);
  assert.deepEqual(layout.views, ["front", "three-quarter", "back"]);
  assert.equal(layout.columns * layout.rows, 3);
  // The limit is a depth of a tenth of the width (0.24 m at 2.4 m wide), and it is not flat.
  const limit = { widthM: 2.4, heightM: 1.2, depthM: 0.24 };
  assert.equal(isFlatSubject(limit), false);
  assert.equal(isFlatSubject({ ...limit, depthM: 0.23 }), true);
  assert.equal(turnaroundLayout(limit).views, undefined);
  const sheet = createFlat(createRaster(192, 216));
  for (let cell = 0; cell < 3; cell++)
    for (let y = 16; y < 56; y++)
      for (let x = 16; x < 176; x++) setPixel(sheet, x, cell * 72 + y, [40, 36, 44, 255]);
  let judged = 0;
  const provider = new ScriptedProvider({
    vision: () => ({
      text: JSON.stringify({ facing: ["front", "three-quarter", "back"], items: [] }),
      costUsd: 0,
    }),
    image: (request) => ({
      images: [{ mediaType: "image/png", bytes: painted(request.prompt, sheet) }],
      costUsd: 0.04,
    }),
    turnaroundSubject: () => {
      judged++;
      return { answer: { type: "choice", choice: "alone" }, costUsd: 0 };
    },
  });
  const record = await runTurnaround({
    subject: "slab",
    photos: await loadPhotos([photoPath]),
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
  assert.ok(record.candidates[0]?.passed, JSON.stringify(record.candidates[0]?.reasons));
  assert.equal(judged, 3);
  assert.equal(existsSync(join(runDir, "c1", "side.png")), false);
  const picked = await pickTurnaround({ runDir, candidate: "c1" });
  assert.equal(picked.views.length, 3);
  assert.equal(picked.lock.turnaround, "turnarounds/slab/three-quarter.png");
  assert.deepEqual(picked.lock.references, [
    "turnarounds/slab/front.png",
    "turnarounds/slab/back.png",
  ]);
});

test("a counter's bounds get four views, not a three-view sheet", () => {
  const counter = { widthM: 2.4, heightM: 0.9, depthM: 0.65 };
  assert.equal(isFlatSubject(counter), false);
  const layout = turnaroundLayout(counter);
  assert.equal(layout.views, undefined);
  assert.deepEqual([layout.columns, layout.rows], [2, 2]);
});

test("a post gets four views, and its slender figures are not empty cells", () => {
  const post = { widthM: 0.1, heightM: 3, depthM: 0.1 };
  assert.equal(isFlatSubject(post), false);
  const layout = turnaroundLayout(post);
  assert.equal(layout.views, undefined);
  assert.equal(layout.size, "1024x1536");
  // A quarter of the tall sheet: 6 x 150 px figures, under the slicer's label fraction of a cell.
  const sheet = createFlat(createRaster(256, 384));
  for (let cell = 0; cell < 4; cell++) {
    const x0 = (cell % 2) * 128 + 61;
    const y0 = Math.floor(cell / 2) * 192 + 21;
    for (let y = 0; y < 150; y++)
      for (let x = 0; x < 6; x++) setPixel(sheet, x0 + x, y0 + y, [40, 36, 44, 255]);
  }
  const cut = cutTurnaround(sheet, style, { layout: { columns: 2, rows: 2 } });
  assert.deepEqual(
    cut.reasons.filter((r) => r.check === "turnaround-cell" && !r.passed),
    [],
  );
  assert.equal(Object.keys(cut.views).length, 4);
});

test("a side cell whose figure is a third of the front's area passes the empty-cell check", () => {
  const sheet = createFlat(createRaster(192, 192));
  [60, 20, 60, 60].forEach((width, cell) => {
    const x0 = (cell % 2) * 96 + 10;
    const y0 = Math.floor(cell / 2) * 96 + 18;
    for (let y = 0; y < 60; y++)
      for (let x = 0; x < width; x++) setPixel(sheet, x0 + x, y0 + y, [40, 36, 44, 255]);
  });
  const cut = cutTurnaround(sheet, style, { layout: { columns: 2, rows: 2 } });
  assert.deepEqual(
    cut.reasons.filter((r) => r.check === "turnaround-cell" && !r.passed),
    [],
  );
  assert.ok(cut.views.side);
});

test("the not-subject check's stability entry names the committed labelled set's bytes", async () => {
  const { createHash } = await import("node:crypto");
  const entries = JSON.parse(
    await readFile(new URL("../../src/qa/stability.json", import.meta.url), "utf8"),
  ) as StabilityEntry[];
  const entry = entries.find((e) => e.checkId === NOT_SUBJECT_CHECK);
  assert.ok(entry);
  const set = await readFile(new URL("../fixtures/turnaround-subject/set.json", import.meta.url));
  assert.equal(entry.labelledSetSha256, createHash("sha256").update(set).digest("hex"));
});

test("candidates and their view decisions run at once, and the record is a serial run's", async () => {
  const { doc, photoPath, provider, runDir, world } = await arrange();
  const sheets = overlapPeak(provider, "generateImage");
  const decisions = overlapPeak(provider, "decide");
  const record = await runTurnaround({
    subject: "fern",
    photos: await loadPhotos([photoPath]),
    bible: styleBibleOf(doc),
    biblePath: doc.path,
    bibleSha256: doc.hash,
    profile: world.profile,
    routes: defaultRoutes,
    provider,
    // Three high-quality sheets at their worst case and their decisions.
    capUsd: 2,
    runDir,
    candidates: 3,
  });
  assert.ok(sheets.peak > 1 && decisions.peak > 1);
  assert.deepEqual(
    record.candidates.map((c) => c.id),
    ["c1", "c2", "c3"],
  );
  for (const c of record.candidates) {
    const [sheet, ...views] = c.calls;
    assert.equal(views.pop()?.operation, "vision");
    assert.equal(sheet?.operation, "turnaround");
    assert.ok(views.every((r) => r.operation === "turnaround-subject"));
    assert.deepEqual(
      views.map((r) => TURNAROUND_VIEWS.findIndex((v) => r.prompt.includes(`the ${v} view`))),
      [0, 1, 2, 3],
    );
    assert.equal(
      c.costUsd,
      c.calls.reduce((sum, r) => sum + r.costUsd!, 0),
    );
  }
});
