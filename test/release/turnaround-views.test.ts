import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadBible } from "../../src/bible.ts";
import { renderContact } from "../../src/contact.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { decodeImage, encodePng, setPixel } from "../../src/image/raster.ts";
import { sha256 } from "../../src/request.ts";
import { defaultRoutes } from "../../src/routes.ts";
import {
  loadPhotos,
  planTurnaround,
  readTurnaround,
  runTurnaround,
  TURNAROUND_VIEWS,
} from "../../src/turnaround.ts";
import { sheetOf, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";
import { painted } from "../fixtures/turnaround-ground.ts";

test("one read per sheet ranks hidden and clean ahead of repeated and missing views", async () => {
  const w = await syntheticWorld();
  const doc = await loadBible(await syntheticBibleMd(w));
  const runDir = w.runsDir;
  await mkdir(runDir);
  const photos = await loadPhotos([join(w.bibleDir, "refs/fern-sheet.png")]);
  const sheets = new Map<string, number>();
  const provider = new ScriptedProvider({
    image: ({ prompt }) => {
      const id = Number(/Candidate (\d+) of/.exec(prompt)?.[1]);
      const bytes = painted(
        prompt,
        sheetOf((_, cell) => {
          setPixel(cell, 48, 56, [90 + id, 100, 110, 255]);
          return cell;
        }),
      );
      sheets.set(sha256(bytes), id);
      return { images: [{ mediaType: "image/png", bytes }], costUsd: 0.04 };
    },
    vision: ({ images }) => {
      assert.equal(images.length, 1);
      const id = sheets.get(sha256(images[0]!.bytes));
      assert.ok(id);
      const facing = [...TURNAROUND_VIEWS];
      if (id === 1) facing[0] = "three-quarter";
      const back = id === 2 ? "missing" : id === 3 ? "hidden" : "visible";
      const items = [
        { name: "goalie's mask", visibility: ["visible", "visible", "visible", back] },
        { name: "hockey stick", visibility: ["visible", "visible", "visible", back] },
      ];
      if (id === 1)
        items.push(
          ...Array.from({ length: 24 }, (_, i) => ({
            name: `badge ${i}`,
            visibility: Array<string>(4).fill("visible"),
          })),
        );
      if (id === 2)
        items.unshift(
          { name: "", visibility: ["visible", "visible", "visible", "missing"] },
          { name: "glove (left)", visibility: ["visible", "missing"] },
        );
      return {
        text: JSON.stringify({ facing, items }),
        costUsd: 0.01,
      };
    },
  });
  const plan = planTurnaround(defaultRoutes, 4);
  assert.deepEqual(
    plan.filter((p) => p.operation === "vision").map((p) => p.estimatedCostUsd),
    Array(4).fill(defaultRoutes.vision.estimatedCostUsd),
  );
  await runTurnaround({
    subject: "fern",
    photos,
    bible: w.bible,
    biblePath: doc.path,
    bibleSha256: doc.hash,
    profile: w.profile,
    routes: defaultRoutes,
    provider,
    capUsd: 2,
    runDir,
    candidates: 4,
  });
  const { candidates, filtering } = await readTurnaround(runDir);
  assert.equal(filtering.find((f) => f.check === "turnaround:views")?.state, "advisory");
  assert.deepEqual(
    candidates.map((c) => c.id),
    ["c3", "c4", "c1", "c2"],
  );
  const findings = [
    [],
    [],
    [{ view: "front", facing: "three-quarter" }],
    [
      { view: "back", missing: "goalie's mask" },
      { view: "back", missing: "hockey stick" },
    ],
  ];
  const rows = await Promise.all(
    candidates.map(async (c, i) => {
      assert.equal(c.passed, true);
      assert.equal(c.costUsd, 0.05);
      assert.deepEqual(
        c.calls.filter((call) => call.operation === "vision").map((call) => call.referenceHashes),
        [[c.sheet.sha256]],
      );
      const failures = c.reasons.filter((r) => !r.passed);
      assert.deepEqual(
        failures.map((r) => r.finding),
        findings[i],
      );
      assert.ok(failures.every((r) => r.shadow && r.check === "turnaround:views"));
      const images = await Promise.all(
        TURNAROUND_VIEWS.map(async (view) =>
          decodeImage(await readFile(join(runDir, c.views[view]!.file))),
        ),
      );
      return { number: Number(c.id.slice(1)), images, captions: failures.map((r) => r.reason) };
    }),
  );
  const refs = photos.map((p) => decodeImage(p.bytes));
  const expected = renderContact(rows, refs).raster;
  const plain = renderContact(
    rows.map(({ number, images }) => ({ number, images })),
    refs,
  ).raster;
  assert.ok(expected.height > plain.height);
  const unlabelled = renderContact(
    rows.map((row) => ({ ...row, captions: row.captions.map(() => "") })),
    refs,
  ).raster;
  assert.notDeepEqual(expected.data, unlabelled.data);
  assert.deepEqual(
    new Uint8Array(await readFile(join(runDir, "contact.png"))),
    new Uint8Array(encodePng(expected)),
  );
});
