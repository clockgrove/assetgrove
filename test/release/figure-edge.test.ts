import "../fixtures/temporary-cwd.ts";
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, decodePng, encodePng } from "../../src/image/raster.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { generateSheet } from "../../src/sheet/generate.ts";
import { SliceError } from "../../src/sheet/slice.ts";
import { syntheticProfile, syntheticWorld } from "../fixtures/synthetic.ts";

test("a generated animation may cross the cell line but must stop before the sheet edge", async () => {
  const world = await syntheticWorld();
  const sheet = createRaster(128, 64);
  async function generate(gap: number) {
    // Frame 1 crosses x=64. Frame 2 ends at the right edge or one pixel short.
    sheet.data.fill(0);
    for (const left of [38, 96 - gap]) {
      for (let y = 12; y < 52; y++) {
        const start = (y * sheet.width + left) * 4;
        sheet.data.fill(255, start, start + 32 * 4);
      }
    }
    const provider = new ScriptedProvider({
      image: () => ({
        images: [{ mediaType: "image/png", bytes: encodePng(sheet) }],
        costUsd: 0.21,
      }),
      vision: () => ({
        text: JSON.stringify({
          families: [{ name: "idle", frames: [1, 2], reason: "standing" }],
          unassigned: [],
        }),
        costUsd: 0.01,
      }),
    });
    return generateSheet({
      spec: {
        kind: "sprite-sheet",
        assetId: "fern",
        animationFamily: "idle",
        frames: { count: 2 },
      },
      specDir: world.dir,
      bible: world.bible,
      bibleDir: world.bibleDir,
      profile: syntheticProfile(),
      slice: { padding: 0 },
      routes: defaultRoutes,
      provider,
      providerName: "scripted",
      importsDir: join(world.dir, "imports"),
    });
  }
  let kept: string | undefined;
  await assert.rejects(generate(0), (error: unknown) => {
    assert.ok(error instanceof SliceError);
    assert.match(error.problems.join(" "), /2.*right/);
    assert.equal(error.spentUsd, 0.21);
    kept = error.kept;
    return true;
  });
  assert.ok(kept);
  assert.deepEqual(decodePng(await readFile(kept)).data, sheet.data);
  const { record } = await generate(1);
  assert.deepEqual(
    record.frames.map((frame) => frame.box.width),
    [32, 32],
  );
});
