import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { importTargets, runAnimationQa } from "../../src/animation/commands.ts";
import { matteBackground } from "../../src/animation/halo.ts";
import { imageGenerators } from "../../src/generators/image.ts";
import { decodePng, encodePng, parseHex } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { stage } from "../../src/loop.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { importSheet, writeFamilies } from "../../src/sheet/import.ts";
import type { Grouping } from "../../src/sheet/types.ts";
import type { GeneratedCandidate, Generator } from "../../src/generators/generator.ts";
import type { AssetSpec, Reason, TargetProfile } from "../../src/types.ts";
import { stageOutcome } from "../../src/commands/stage.ts";
import { sha256Hex } from "../../src/library/canonical.ts";
import { fringeCases, fringedStill, outlinedSprite } from "../fixtures/fringe.ts";
import { DEFAULT_FAMILIES, syntheticSheet } from "../fixtures/sheet.ts";
import { scriptedProvider, syntheticProfile, syntheticWorld } from "../fixtures/synthetic.ts";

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
    sheet: syntheticSheet({ families: DEFAULT_FAMILIES.slice(0, 2) }).png,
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

test("a filtered candidate keeps its image and reasons in run.json, stage's JSON and the contact sheet", async () => {
  const w = await syntheticWorld();
  const styled: TargetProfile = { ...w.profile, style: profile().style! };
  approveProfile(styled, { targetDir: w.targetDir });
  const { run, runDir } = await stage({
    spec: { kind: "still", assetId: "den", animationFamily: "idle" },
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.bibleDir,
    profile: styled,
    routes: defaultRoutes,
    provider: scriptedProvider({ drawFrame: () => fringedStill(96) }),
    providerName: "scripted",
    generators: imageGenerators,
    runsDir: w.runsDir,
    candidates: 1,
  });
  const recorded = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
  const [kept] = recorded.rejections;
  assert.deepEqual([kept.id, kept.file, recorded.contactSheet], ["c1", "c1.png", "contact.png"]);
  assert.equal(sha256Hex(await readFile(join(runDir, kept.file))), kept.sha256);
  const failing = (r: { reasons: Reason[] }) =>
    r.reasons.filter((x) => !x.passed && !x.shadow).map((x) => [x.check, x.reason]);
  const fringe =
    /^frame 1: \d+ of \d+ edge pixels are closer to the matte's background #[0-9a-f]{6} than to the figure's interior within 4 px \(\d+\.\d%, limit 8\.0%\)$/;
  const [[check, reason]] = failing(kept) as [[string, string]];
  assert.deepEqual(failing(kept), [["edge-halo", reason]]);
  assert.match(reason, fringe);
  const out = stageOutcome(run, runDir, w.bible);
  assert.equal(out.error?.code, "qa_found_nothing");
  assert.match(out.error?.message ?? "", /1 filtered: edge-halo 1/);
  const listed = (out.fields["filtered"] as Array<{ id: string; reasons: Reason[] }>)[0]!;
  assert.deepEqual([listed.id, failing(listed)], ["c1", [[check, reason]]]);
  // The contact sheet's row for the filtered candidate is tinted and labelled (src/contact.ts).
  const sheet = decodePng(await readFile(join(runDir, "contact.png")));
  const has = (rgba: number[]) =>
    Array.from({ length: sheet.width * sheet.height }).some((_, i) =>
      rgba.every((v, k) => sheet.data[i * 4 + k] === v),
    );
  assert.ok(has([246, 214, 214, 255]), "the filtered row's cell tint");
  assert.ok(has([150, 30, 30, 255]), "the filtered row's label ink");
});

test("under binary alpha a drawn outline on a dark backdrop is not a fringe; a backdrop rim still is", async () => {
  const w = await syntheticWorld();
  const pixelArt: TargetProfile = {
    ...w.profile,
    style: {
      alpha: { mode: "binary" },
      edges: "crisp",
      color: { rule: "palette", palette: ["#1a1c2c", "#ef7d57", "#b13e53", "#48362a", "#d6d2cb"] },
    },
  };
  approveProfile(pixelArt, { targetDir: w.targetDir });
  const failing = async (drawFrame: () => Raster) => {
    const { run } = await stage({
      spec: { kind: "still", assetId: "den", animationFamily: "idle" },
      specDir: w.dir,
      bible: w.bible,
      bibleDir: w.bibleDir,
      profile: pixelArt,
      routes: defaultRoutes,
      provider: scriptedProvider({ drawFrame }),
      providerName: "scripted",
      generators: imageGenerators,
      runsDir: w.runsDir,
      candidates: 1,
    });
    const all = [...run.candidates, ...(run.rejections ?? [])].flatMap((c) => c.reasons);
    return all.filter((r) => r.check === "edge-halo" && !r.passed).length;
  };
  assert.equal(await failing(() => outlinedSprite(16, [40, 40, 40])), 0);
  assert.equal(await failing(() => fringedStill(256)), 1);
});

test("stage rejects a still whose matte left a fringe of its backdrop, naming the share and limit", async () => {
  const w = await syntheticWorld();
  // Soft alpha and full colour: stage's styled path, which keeps the image's own colours.
  const styled: TargetProfile = {
    ...w.profile,
    style: { alpha: { mode: "soft" }, color: { rule: "full" } },
  };
  approveProfile(styled, { targetDir: w.targetDir });
  const still: AssetSpec = { kind: "still", assetId: "den", animationFamily: "idle" };
  // The real still generator, with what it returns kept for the reasons stage filtered it by.
  const generated: GeneratedCandidate[] = [];
  const capturing: Generator[] = imageGenerators.map((g) =>
    g.kind !== "still"
      ? g
      : {
          ...g,
          async generate(input) {
            const out = await g.generate(input);
            generated.push(out);
            return out;
          },
        },
  );
  const { run } = await stage({
    spec: still,
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.bibleDir,
    profile: styled,
    routes: defaultRoutes,
    provider: scriptedProvider({ drawFrame: () => fringedStill(96) }),
    providerName: "scripted",
    generators: capturing,
    runsDir: w.runsDir,
  });
  // Every candidate is filtered by QA, and the edge-halo reason is what failed it.
  assert.ok(generated.length > 0);
  assert.equal(run.candidates.length, 0);
  assert.equal(run.filtered, generated.length);
  for (const g of generated) {
    assert.deepEqual(g.parameters["matteBackgrounds"], ["#f5f3ee"]);
    const halo = g.qa.reasons.filter((r) => r.check === "edge-halo");
    assert.equal(halo.length, 1);
    assert.equal(halo[0]!.passed, false);
    assert.equal(halo[0]!.source, "deterministic");
    assert.match(
      halo[0]!.reason,
      /^frame 1: \d+ of \d+ edge pixels are closer to the matte's background #f5f3ee than to the figure's interior within 4 px \(\d+\.\d%, limit 8\.0%\)$/,
    );
    assert.equal(g.qa.passed, false);
    assert.deepEqual(
      g.qa.reasons.filter((r) => !r.passed && r.shadow !== true).map((r) => r.check),
      ["edge-halo"],
    );
  }
});

test("stage leaves a still that came already cut out to the fringe measure alone: the painterly edge is not rejected", async () => {
  const w = await syntheticWorld();
  const styled: TargetProfile = {
    ...w.profile,
    style: { alpha: { mode: "soft" }, color: { rule: "full" } },
  };
  approveProfile(styled, { targetDir: w.targetDir });
  // The painterly fixture, which the 64-distance measure rejects at its default, drawn cut out.
  const painterly = fringeCases().find((c) => c.name === "painterly-soft")!;
  const generated: GeneratedCandidate[] = [];
  const capturing: Generator[] = imageGenerators.map((g) =>
    g.kind !== "still"
      ? g
      : {
          ...g,
          async generate(input) {
            const out = await g.generate(input);
            generated.push(out);
            return out;
          },
        },
  );
  const { run } = await stage({
    spec: { kind: "still", assetId: "den", animationFamily: "idle" },
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.bibleDir,
    profile: styled,
    routes: defaultRoutes,
    provider: scriptedProvider({ drawFrame: () => painterly.frame }),
    providerName: "scripted",
    generators: capturing,
    runsDir: w.runsDir,
  });
  assert.ok(generated.length > 0);
  for (const g of generated) {
    // No matte ran, so no background is recorded and no edge-halo reason is given.
    assert.deepEqual(g.parameters["matteBackgrounds"], [null]);
    assert.deepEqual(
      g.qa.reasons.filter((r) => r.check === "edge-halo"),
      [],
    );
  }
  assert.equal(run.candidates.length, generated.length);
});
