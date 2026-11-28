import "./fixtures/env.ts";
import { approveProfile } from "./fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { importTargets, runAnimationQa } from "../src/animation/commands.ts";
import { matteBackground } from "../src/animation/halo.ts";
import { imageGenerators } from "../src/generators/image.ts";
import { decodePng, encodePng, parseHex } from "../src/image/raster.ts";
import { stage } from "../src/loop.ts";
import { defaultRoutes } from "../src/routes.ts";
import { importSheet, writeFamilies } from "../src/sheet/import.ts";
import type { Grouping } from "../src/sheet/types.ts";
import type { AssetSpec, TargetProfile } from "../src/types.ts";
import { syntheticSheet } from "./fixtures/sheet.ts";
import { scriptedProvider, syntheticProfile, syntheticWorld } from "./fixtures/synthetic.ts";

function profile(): TargetProfile {
  return { ...syntheticProfile(), style: { alpha: { mode: "soft" }, color: { rule: "full" } } };
}

const FRAMES = [5, 6, 7, 8, 9, 10];

test("sheet import and animation-qa measure the fringe against each frame's matte background", async () => {
  const root = await mkdtemp(join(tmpdir(), "assetgrove-fringe-import-"));
  const targetDir = join(root, "target");
  await mkdir(targetDir);
  approveProfile(syntheticProfile(), { targetDir });
  const { record, importDir } = await importSheet({
    digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
    sheet: syntheticSheet().png,
    sheetPath: "sheet.png",
    tool: "hand drawn",
    assetId: "fern",
    profile: profile(),
    importsDir: join(root, "imports"),
    importId: "imp1",
  });
  const background = matteBackground(record.frames.find((f) => f.id === 5)?.transforms);
  assert.ok(background, "the frame's provenance records its matte's background");
  const grouping: Grouping = {
    status: "confirmed",
    families: [{ name: "walk-right", frames: FRAMES, reason: "author's grouping" }],
    unassigned: [],
  };
  // write-families: the clean matte passes, measured against the background the matte removed.
  const { families } = await writeFamilies({ importDir, grouping, targetDir });
  const written = families[0]!.animation.reasons.filter((r) => r.check === "edge-halo");
  assert.equal(written.length, 1);
  assert.equal(written[0]!.passed, true);
  assert.ok(written[0]!.reason.includes(`closer to the matte's background ${background}`));

  // animation-qa on the import reads the same backgrounds from the import record.
  const targets = await importTargets(importDir);
  const target = targets.find((t) => t.family === "walk-right")!;
  assert.deepEqual(
    target.backgrounds,
    FRAMES.map((id) => matteBackground(record.frames.find((f) => f.id === id)?.transforms)),
  );

  // Frame 2's edge left in the backdrop's colour: animation-qa fails it, naming share and limit.
  const strip = decodePng(new Uint8Array(await readFile(target.path)));
  const bg = parseHex(target.backgrounds![1]!);
  const w = target.frame.width;
  const alphaAt = (x: number, y: number) =>
    x < w || x >= 2 * w || y < 0 || y >= strip.height
      ? 0
      : (strip.data[(y * strip.width + x) * 4 + 3] ?? 0);
  for (let y = 0; y < strip.height; y++) {
    for (let x = w; x < 2 * w; x++) {
      const a = alphaAt(x, y);
      const edge =
        a > 0 &&
        (a < 255 ||
          alphaAt(x - 1, y) === 0 ||
          alphaAt(x + 1, y) === 0 ||
          alphaAt(x, y - 1) === 0 ||
          alphaAt(x, y + 1) === 0);
      if (edge) strip.data.set(bg, (y * strip.width + x) * 4);
    }
  }
  await writeFile(target.path, encodePng(strip));
  const { results } = await runAnimationQa({
    targets: [target],
    outDir: join(root, "qa"),
    routes: defaultRoutes,
    capUsd: 0,
  });
  const failed = results[0]!.report.reasons.filter((r) => r.check === "edge-halo" && !r.passed);
  assert.deepEqual(
    failed.map((r) => r.frames),
    [[2]],
  );
  assert.match(
    failed[0]!.reason,
    new RegExp(
      `^frame 2: \\d+ of \\d+ edge pixels are closer to the matte's background ${background} than to the figure's interior within 4 px \\(\\d+\\.\\d%, limit 8\\.0%\\)$`,
    ),
  );
});

test("stage records each still's matte background in its provenance and checks the fringe against it", async () => {
  const w = await syntheticWorld();
  approveProfile(w.profile, { targetDir: w.targetDir });
  const still: AssetSpec = { kind: "still", assetId: "den", animationFamily: "idle" };
  const { run } = await stage({
    spec: still,
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.bibleDir,
    profile: w.profile,
    routes: defaultRoutes,
    provider: scriptedProvider(),
    providerName: "scripted",
    generators: imageGenerators,
    runsDir: w.runsDir,
  });
  assert.ok(run.candidates.length > 0);
  for (const c of run.candidates) {
    const recorded = c.provenance.parameters["matteBackgrounds"];
    assert.ok(Array.isArray(recorded) && recorded.length === 1);
    assert.match(String(recorded[0]), /^#[0-9a-f]{6}$/);
    const halo = c.reasons.filter((r) => r.check === "edge-halo");
    assert.equal(halo.length, 1);
    assert.equal(halo[0]!.source, "deterministic");
    assert.ok(halo[0]!.reason.includes(`closer to the matte's background ${recorded[0]}`));
  }
});
