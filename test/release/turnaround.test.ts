import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadBible } from "../../src/bible.ts";
import { styleBibleOf } from "../../src/bible-view.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { encodePng } from "../../src/image/raster.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { withRunScope } from "../../src/runs/journal.ts";
import {
  TURNAROUND_FILE,
  TURNAROUND_VIEWS,
  loadPhotos,
  pickTurnaround,
  planTurnaround,
  readTurnaround,
  runTurnaround,
  turnaroundLayout,
} from "../../src/turnaround.ts";
import { drawSubject, sheetOf, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("a wide layout's larger sheet raises the turnaround sheet's planned cost bound", () => {
  const square = defaultRoutes["turnaround"]!;
  const wide = turnaroundLayout({ widthM: 3, depthM: 2, heightM: 2 });
  assert.equal(wide.size, "1536x1024");
  const plan = planTurnaround(defaultRoutes, 2, wide);
  const sheet = plan.find((p) => p.operation === "turnaround")!;
  assert.ok(sheet.estimatedCostUsd > square.estimatedCostUsd);
  // Nano Banana 3: the worst case at the wide size's tier, 2K.
  assert.equal(sheet.estimatedCostUsd, 0.147648);
  // A route priced by area: its bound scaled by the larger size's pixel count.
  const area = { ...square, model: "vendor/area-priced-image", estimatedCostUsd: 0.1 };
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
  await assert.rejects(loadPhotos([path]), { name: "InputError" });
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
