import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, decodePng, encodePng, getPixel, setPixel } from "../../src/image/raster.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { generateSheet } from "../../src/sheet/generate.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";

test("a transparent sheet keeps even its entirely opaque middle cell on source alpha", async () => {
  const w = await syntheticWorld();
  const sheet = createRaster(192, 192);
  for (let cell = 0; cell < 9; cell++) {
    const inset = cell === 4 ? 0 : 10;
    for (let y = inset; y < 64 - inset; y++)
      for (let x = inset; x < 64 - inset; x++)
        setPixel(sheet, 64 * (cell % 3) + x, 64 * Math.floor(cell / 3) + y, [8, 8, 8, 255]);
  }
  const provider = new ScriptedProvider({
    image: () => ({ images: [{ mediaType: "image/png", bytes: encodePng(sheet) }] }),
    vision: () => ({
      text: JSON.stringify({
        families: [{ name: "walk", frames: [1, 2, 3, 4, 5, 6, 7, 8, 9], reason: "cycle" }],
        unassigned: [],
      }),
    }),
  });
  const { record, importDir } = await generateSheet({
    spec: { kind: "sprite-sheet", assetId: "fern", animationFamily: "walk", frames: { count: 9 } },
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.bibleDir,
    profile: w.profile,
    slice: { grid: { columns: 3, rows: 3 } },
    provider,
    providerName: "scripted",
    routes: defaultRoutes,
    importsDir: join(w.dir, "imports"),
  });
  assert.equal(record.frames.length, 9);
  for (const frame of record.frames) {
    assert.equal(frame.transforms.find((t) => t.op === "matte")?.["mode"], "source-alpha");
    assert.ok(!frame.checks.some((c) => c.check === "halo" || c.check === "background"));
  }
  const middle = decodePng(await readFile(join(importDir, record.frames[4]!.file)));
  assert.deepEqual(getPixel(middle, 0, 0), [8, 8, 8, 255]);
});
