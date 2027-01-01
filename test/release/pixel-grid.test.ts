/**
 * Generated pixel art is resampled onto its true pixel grid before the checks: `regrid`
 * detects the art-pixel size and offset and samples one colour per art pixel, an image with no grid
 * passes unchanged with the reason recorded, and `stage` under `style.rendering: "pixel"` runs it
 * before `apply-style`, records it, and judges the strip with the `pixel-grid` check.
 */
import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { imageGenerators } from "../../src/generators/image.ts";
import { stage } from "../../src/loop.ts";
import { artHeightBand } from "../../src/image/pixel-grid.ts";
import { createRaster, setPixel } from "../../src/image/raster.ts";
import { pixelFitReason, pixelGridReason, styleFrames } from "../../src/postprocess.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { resolveStyle } from "../../src/style.ts";
import { runOperation } from "../../src/transform/run.ts";
import type { TargetProfile } from "../../src/types.ts";
import {
  BACKGROUND,
  padded,
  paintedDisc,
  pixelSprite,
  unevenUpscale,
} from "../fixtures/pixel-art.ts";
import { scriptedProvider, syntheticWorld } from "../fixtures/synthetic.ts";

const item = (raster: ReturnType<typeof pixelSprite>) => ({
  name: "art",
  raster,
  mediaType: "image/png",
  meta: {},
});

test("regrid recovers art drawn in uneven blocks: one colour per art pixel, size and offset recorded", () => {
  const art = pixelSprite(32);
  const { items, step } = runOperation([item(unevenUpscale(art, 8.125, 1))], { op: "regrid" });
  const grid = step.report?.["grid"] as {
    size: { width: number; height: number };
    offset: { x: number; y: number };
    cells: { columns: number; rows: number };
  };
  assert.deepEqual(grid.cells, { columns: 32, rows: 32 });
  assert.ok(Math.abs(grid.size.width - 8.125) < 0.2, JSON.stringify(grid));
  assert.ok(Math.abs(grid.size.height - 8.125) < 0.2, JSON.stringify(grid));
  const out = items[0]!.raster;
  assert.deepEqual([out.width, out.height], [32, 32]);
  // Within the fixture's colour noise of the art, art pixel by art pixel.
  for (let i = 0; i < art.data.length; i++)
    assert.ok(Math.abs(out.data[i]! - art.data[i]!) <= 8, `byte ${i}`);
});

test("regrid records where a grid that starts inside the image starts, from the detector's cuts", () => {
  const { step } = runOperation([item(padded(unevenUpscale(pixelSprite(24, 3), 10, 0), 5, 9))], {
    op: "regrid",
  });
  const grid = step.report?.["grid"] as { size: unknown; offset: unknown };
  assert.deepEqual(grid.size, { width: 10, height: 10 });
  assert.deepEqual(grid.offset, { x: 5, y: 9 });
});

test("an image already on its grid passes regrid unchanged, and the step records why", () => {
  const art = pixelSprite(48);
  const { items, step } = runOperation([item(art)], { op: "regrid" });
  assert.equal(items[0]!.raster, art);
  assert.equal(step.report?.["grid"], null);
  assert.equal(typeof step.report?.["reason"], "string");
  assert.deepEqual(step.inputs, step.outputs);
});

test("stage under pixel rendering regrids before apply-style and places the art one art pixel per frame pixel", async () => {
  const w = await syntheticWorld();
  const profile: TargetProfile = { ...w.profile, style: { rendering: "pixel" } };
  approveProfile(profile, { targetDir: w.targetDir });
  const art = pixelSprite(24, 3);
  const { run } = await stage({
    spec: { kind: "still", assetId: "den", animationFamily: "idle" },
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.bibleDir,
    profile,
    routes: defaultRoutes,
    provider: scriptedProvider({ drawFrame: () => unevenUpscale(art, 6.33, 0.5) }),
    providerName: "scripted",
    generators: imageGenerators,
    runsDir: w.runsDir,
    candidates: 1,
  });
  const candidate = run.candidates[0]!;
  const steps = candidate.provenance.steps ?? [];
  assert.deepEqual(
    steps.slice(0, 2).map((s) => s.op),
    ["regrid", "apply-style"],
  );
  const grid = steps[0]!.report?.["grid"] as { cells: { columns: number; rows: number } };
  assert.deepEqual(grid.cells, { columns: 24, rows: 24 });
  const check = candidate.reasons.find((r) => r.check === "pixel-grid");
  assert.equal(check?.passed, true, JSON.stringify(check));
  // The sprite's body (the art less its background) keeps its width in art pixels in the frame.
  const bounds = candidate.fields["bounds"] as { width: number };
  const xs = Array.from({ length: 24 * 24 }, (_, i) => i)
    .filter((i) => art.data[i * 4] !== BACKGROUND[0])
    .map((i) => i % 24);
  assert.equal(bounds.width, Math.max(...xs) - Math.min(...xs) + 1);
});

test("pixel-grid fails a frame left off its grid; art with no grid larger than the frame fails pixel-fit", () => {
  const style = resolveStyle({ rendering: "pixel" });
  const frame = { width: 32, height: 32 };
  const anchor = { x: 16, y: 31 };
  const unrecovered = styleFrames([unevenUpscale(pixelSprite(24, 3), 6.33, 0.5)], {
    frame,
    anchor,
    style,
    pixel: { recover: false },
  });
  const left = pixelGridReason(unrecovered!.grid!);
  assert.equal(left.passed, false);
  assert.ok(left.reason.includes("not resampled onto its grid"), left.reason);
  // A painted subject has no art-pixel grid: left as drawn, too large for the frame, not shrunk.
  const smooth = styleFrames([paintedDisc(96)], { frame, anchor, style, pixel: {} });
  assert.equal(smooth!.grid!.frames[0]!.recovered, false);
  assert.equal(pixelGridReason(smooth!.grid!).passed, true);
  assert.equal(pixelFitReason(smooth!.grid!).passed, false);
  assert.deepEqual(smooth!.grid!.frame, frame);
  assert.ok(smooth!.grid!.art.width > frame.width);
});

test("pixel-grid fails a frame whose grid was found and refused, and names why a frame with no grid passed", () => {
  const style = resolveStyle({ rendering: "pixel" });
  // A painted subject that fits the frame: left as drawn, and the passing verdict says why.
  const fits = styleFrames([paintedDisc(40)], {
    frame: { width: 64, height: 64 },
    anchor: { x: 32, y: 63 },
    style,
    pixel: {},
  });
  const passed = pixelGridReason(fits!.grid!);
  assert.equal(passed.passed, true);
  assert.ok(passed.reason.includes(fits!.grid!.frames[0]!.reason!), passed.reason);
  const refused = pixelGridReason({
    frames: [
      {
        reason: "the grid found has cells 12 image pixels wide but 20 tall",
        rejected: true,
        recovered: false,
      },
    ],
    frame: { width: 64, height: 64 },
    art: { width: 40, height: 40 },
  });
  assert.equal(refused.passed, false);
  assert.ok(refused.reason.includes("12 image pixels wide but 20 tall"), refused.reason);
});

test("pixel art at the frame's size or under is placed whole at scale 1; one pixel over fails pixel-fit, not pixel-grid", () => {
  const style = resolveStyle({ rendering: "pixel" });
  const frame = { width: 32, height: 32 };
  for (const side of [31, 32, 33]) {
    // A cut-out square of art drawn one image pixel per art pixel, in alternating colours.
    const art = createRaster(side + 8, side + 8);
    for (let y = 0; y < side; y++)
      for (let x = 0; x < side; x++)
        setPixel(art, x + 4, y + 4, (x + y) % 2 ? [40, 40, 60, 255] : [200, 80, 40, 255]);
    const styled = styleFrames([art], { frame, anchor: { x: 16, y: 31 }, style, pixel: {} })!;
    assert.deepEqual(styled.grid!.art, { width: side, height: side }, `${side}`);
    assert.deepEqual(styled.grid!.frame, frame, `${side}`);
    assert.equal(pixelGridReason(styled.grid!).passed, true, `${side}`);
    const fit = pixelFitReason(styled.grid!);
    assert.deepEqual([fit.check, fit.passed], ["pixel-fit", side <= frame.width], `${side}`);
    // Never shrunk: art that fits keeps every art pixel; larger art fills the frame, cropped.
    const placed = Math.min(side, frame.width);
    assert.deepEqual([styled.bounds.width, styled.bounds.height], [placed, placed], `${side}`);
  }
});

/** {@link squareArt} drawn as 3x3 blocks of image pixels on a plain background: a grid regrid recovers. */
function griddedArt(side: number) {
  return padded(unevenUpscale(squareArt(side, 0), 3, 0, 0), 6, 6);
}

/** A cut-out square of art `side` art pixels, one image pixel each, in random colours. */
function squareArt(side: number, pad = 4) {
  const art = createRaster(side + 2 * pad, side + 2 * pad);
  let seed = side;
  const next = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed >>> 24;
  };
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) setPixel(art, x + pad, y + pad, [next(), next(), next(), 255]);
  return art;
}

test("stage fits art drawn finer than the asked art height onto the asked grid, recorded as fit-art", async () => {
  const w = await syntheticWorld();
  const profile: TargetProfile = { ...w.profile, style: { rendering: "pixel" } };
  approveProfile(profile, { targetDir: w.targetDir });
  const { run } = await stage({
    spec: {
      kind: "still",
      assetId: "den",
      animationFamily: "idle",
      frames: { width: 64, height: 64, artHeight: 24 },
    },
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.bibleDir,
    profile,
    routes: defaultRoutes,
    provider: scriptedProvider({ drawFrame: () => unevenUpscale(pixelSprite(60, 3), 5, 0.5) }),
    providerName: "scripted",
    generators: imageGenerators,
    runsDir: w.runsDir,
    candidates: 1,
  });
  const candidate = run.candidates[0]!;
  const steps = candidate.provenance.steps ?? [];
  assert.deepEqual(
    steps.slice(0, 3).map((s) => s.op),
    ["regrid", "fit-art", "apply-style"],
  );
  assert.equal(steps[1]!.report?.["height"], 24);
  for (const check of ["pixel-grid", "pixel-fit"]) {
    const reason = candidate.reasons.find((r) => r.check === check);
    assert.equal(reason?.passed, true, JSON.stringify(reason));
  }
  assert.equal((candidate.fields["bounds"] as { height: number }).height, 24);
});

test("the asked art height's band holds whole heights within a sixth, rounded inward", () => {
  assert.deepEqual(artHeightBand(24), [20, 28]);
  assert.deepEqual(artHeightBand(48), [40, 56]);
  // One sixth of 16 is 2.67: 13 and 19 are more than a sixth off.
  assert.deepEqual(artHeightBand(16), [14, 18]);
  assert.deepEqual(artHeightBand(10), [9, 11]);
  assert.deepEqual(artHeightBand(64), [54, 74]);
  for (const asked of [1, 5, 10, 16, 20, 32, 64, 97]) {
    const [low, high] = artHeightBand(asked);
    assert.ok(asked - low <= asked / 6 && high - asked <= asked / 6, `${asked}`);
    assert.ok(asked - (low - 1) > asked / 6 && high + 1 - asked > asked / 6, `${asked}`);
  }
});

test("the asked art height's band is a sixth either side: art inside it is kept, finer is resampled, coarser fails pixel-fit naming both sizes", () => {
  const style = resolveStyle({ rendering: "pixel" });
  const frame = { width: 48, height: 48 };
  const anchor = { x: 24, y: 47 };
  for (const [side, placed, passed] of [
    [19, 19, false],
    [20, 20, true],
    [28, 28, true],
    [29, 24, true],
  ] as const) {
    const styled = styleFrames([griddedArt(side)], {
      frame,
      anchor,
      style,
      pixel: { artHeight: 24 },
    })!;
    assert.deepEqual(styled.grid!.asked, { height: 24, band: [20, 28] }, `${side}`);
    assert.equal(styled.bounds.height, placed, `${side}`);
    assert.equal(styled.fitStep!.report?.["factor"], side > 28 ? 0.828 : null, `${side}`);
    assert.equal(pixelGridReason(styled.grid!).passed, true, `${side}`);
    const fit = pixelFitReason(styled.grid!);
    assert.equal(fit.passed, passed, `${side}: ${fit.reason}`);
    if (!passed)
      assert.ok(fit.reason.includes(`${side}x${side} px`) && fit.reason.includes("24 px"));
  }
});

test("a strip's frames share one fit factor, from the tallest, and art still in 2x2 blocks is recovered before it is measured", () => {
  const style = resolveStyle({ rendering: "pixel" });
  const frame = { width: 48, height: 48 };
  const strip = styleFrames([griddedArt(40), griddedArt(36)], {
    frame,
    anchor: { x: 24, y: 47 },
    style,
    pixel: { artHeight: 24 },
  })!;
  assert.equal(strip.fitStep!.report?.["factor"], 0.6);
  assert.deepEqual(
    strip.grid!.frames.map((f) => f.art?.height),
    [24, 22],
  );
  assert.equal(pixelFitReason(strip.grid!).passed, true);
  // 16 art pixels drawn as 2x2 blocks: 32 px tall as regrid left it, 16 once recovered, too coarse.
  const blocks = unevenUpscale(squareArt(16, 0), 2, 0, 0);
  const coarse = styleFrames([padded(blocks, 4, 4)], {
    frame,
    anchor: { x: 24, y: 47 },
    style,
    pixel: { recover: true, artHeight: 24 },
  })!;
  assert.equal(coarse.grid!.frames[0]!.art?.height, 16);
  assert.equal(pixelFitReason(coarse.grid!).passed, false);
});

test("art with no recovered grid is never resampled to the asked art height: pixel-fit refuses it when too tall", () => {
  const style = resolveStyle({ rendering: "pixel" });
  // A painted subject (not pixel art) and art already one image pixel per art pixel: no grid found.
  for (const [raster, frame] of [
    [paintedDisc(128), { width: 64, height: 64 }],
    [squareArt(29), { width: 48, height: 48 }],
  ] as const) {
    const styled = styleFrames([raster], {
      frame,
      anchor: { x: frame.width / 2, y: frame.height - 1 },
      style,
      pixel: { artHeight: 24 },
    })!;
    assert.equal(styled.fitStep!.report?.["factor"], null);
    const [fitted] = styled.fitStep!.report!["perInput"] as Array<{ ungridded?: true }>;
    assert.equal(fitted!.ungridded, true);
    assert.equal(styled.grid!.frames[0]!.recovered, false);
    assert.ok(styled.grid!.frames[0]!.art!.height > 28);
    const fit = pixelFitReason(styled.grid!);
    assert.equal(fit.passed, false, fit.reason);
    assert.ok(fit.reason.includes("no art-pixel grid was recovered"), fit.reason);
  }
});

test("a still drawn coarser than asked is redrawn finer, at most twice, then refused by pixel-fit naming both sizes", async () => {
  const w = await syntheticWorld();
  const profile: TargetProfile = { ...w.profile, style: { rendering: "pixel" } };
  approveProfile(profile, { targetDir: w.targetDir });
  for (const [fineFrom, calls, passed] of [
    [1, 2, true],
    [9, 3, false],
    [1, 1, false],
  ] as const) {
    let call = 0;
    // Coarse art (about 16 art pixels tall for the asked 24) until call `fineFrom`, then finer.
    const coarse = pixelSprite(20, 3);
    if (calls === 1) coarse.data.copyWithin(0, 2 * 20 * 4); // Cut the top off before a possible redraw.
    const drawFrame = () =>
      call++ < fineFrom ? unevenUpscale(coarse, 5, 0.5) : unevenUpscale(pixelSprite(60, 3), 5, 0.5);
    const { run } = await stage({
      spec: {
        kind: "still",
        assetId: `den${calls}`,
        subject: "den",
        animationFamily: "idle",
        frames: { width: 64, height: 64, artHeight: 24 },
      },
      specDir: w.dir,
      bible: w.bible,
      bibleDir: w.bibleDir,
      profile,
      routes: defaultRoutes,
      provider: scriptedProvider({ drawFrame }),
      providerName: "scripted",
      generators: imageGenerators,
      runsDir: w.runsDir,
      candidates: 1,
    });
    assert.equal(call, calls);
    const reasons = run.candidates[0]?.reasons ?? run.rejections?.[0]?.reasons ?? [];
    if (calls === 1) assert.equal(reasons.find((r) => r.check === "figure-edge")?.passed, false);
    const fit = reasons.find((r) => r.check === "pixel-fit")!;
    assert.equal(fit.passed, passed, fit.reason);
    if (!passed) assert.ok(fit.reason.includes("24 px"), fit.reason);
  }
});
