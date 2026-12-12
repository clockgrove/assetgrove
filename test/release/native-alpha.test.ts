/**
 * #1013: stage's cut-out still asks a route whose model draws transparency for it and keeps the
 * returned alpha, matting only an opaque answer; each candidate records its path. A route that
 * cannot draw transparency asks exactly what it asked before.
 */
import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ImageRequest } from "../../src/gateway/provider.ts";
import {
  ALPHA_PATH_CHECK,
  imageGenerators,
  judgeHoles,
  stillGenerator,
} from "../../src/generators/image.ts";
import type { Caller } from "../../src/calls.ts";
import { createRaster, decodePng } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { stage } from "../../src/loop.ts";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
import { defaultRoutes, resolveRoute } from "../../src/routes.ts";
import type { Routes } from "../../src/routes.ts";
import type { AssetSpec, TargetProfile } from "../../src/types.ts";
import { pixelSprite } from "../fixtures/pixel-art.ts";
import { drawSubject, scriptedProvider, syntheticWorld } from "../fixtures/synthetic.ts";

const still: AssetSpec = {
  kind: "still",
  assetId: "den",
  animationFamily: "idle",
};
const GATEWAY = "vercel-ai-gateway";
/** The size both routes ask (1K, 1024x1024), so each image matches what its call asked. */
const SIZE = 1024;

/** The background a scripted image request's Gemini `responseFormat` image entry asks, if any. */
function askedBackground(request: ImageRequest): unknown {
  const formats = request.providerOptions?.["google"]?.["responseFormat"];
  const image = Array.isArray(formats)
    ? (formats as Array<Record<string, unknown>>).find((f) => f["type"] === "image")
    : undefined;
  return image?.["background"];
}

/** The synthetic subject with its plain background made transparent, as a model draws it cut out. */
function cutOut(r: Raster): Raster {
  for (let i = 0; i < r.data.length; i += 4)
    if (r.data[i] === 245 && r.data[i + 1] === 243 && r.data[i + 2] === 238) r.data[i + 3] = 0;
  return r;
}

async function staged(routes: Routes, draw: (request: ImageRequest) => Raster) {
  const w = await syntheticWorld();
  approveProfile(w.profile, { targetDir: w.targetDir });
  const provider = scriptedProvider({
    drawFrame: (_frame, request) => draw(request),
    cutout: () => 0.1,
    // Each image is checked against what its call asked (#915).
    reported: {},
  });
  const { run, runDir } = await stage({
    spec: still,
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.bibleDir,
    profile: w.profile,
    routes,
    provider,
    providerName: "scripted",
    generators: imageGenerators,
    runsDir: w.runsDir,
  });
  const images = provider.calls.flatMap((c) => (c.kind === "image" ? [c.request] : []));
  const decided = (operation: string) =>
    provider.calls.filter((c) => c.kind === "decide" && c.request.operation === operation).length;
  const [cutouts, holes] = [decided("cutout"), decided("holes")];
  return { run, runDir, profile: w.profile, images, cutouts, holes };
}

/** Whether a delivered image has a row inside its subject's rows with no opaque pixel. */
function rowGap(r: Raster): boolean {
  const opaque = Array.from({ length: r.height }, (_, y) =>
    Array.from({ length: r.width }, (_, x) => r.data[(y * r.width + x) * 4 + 3]!).some(
      (a) => a >= 128,
    ),
  );
  const first = opaque.indexOf(true);
  const last = opaque.lastIndexOf(true);
  return opaque.slice(first, last + 1).includes(false);
}

const nativeRoutes: Routes = {
  ...defaultRoutes,
  still: { ...defaultRoutes.still, nativeAlpha: true },
};

test("on a route that draws transparency, stage asks for it, keeps the returned alpha and records native alpha; cutout and holes judge every candidate", async () => {
  const { run, images, cutouts, holes } = await staged(nativeRoutes, (r) =>
    askedBackground(r) === "transparent" ? cutOut(drawSubject(SIZE)) : drawSubject(SIZE),
  );
  assert.ok(images.length > 0);
  for (const r of images) assert.equal(askedBackground(r), "transparent");
  assert.equal(run.candidates.length, 4);
  assert.equal(cutouts, 4);
  assert.equal(holes, 4);
  for (const c of run.candidates) {
    const p = c.provenance.parameters;
    assert.equal(p["alphaPath"], "native-alpha");
    assert.equal(p["nativeAlphaAsked"], true);
    assert.deepEqual(p["matteBackgrounds"], [null]);
    assert.equal(
      c.provenance.calls.find((k) => k.operation === "still")?.output?.requested.background,
      "transparent",
    );
    assert.equal(c.reasons.find((x) => x.check === ALPHA_PATH_CHECK)?.passed, true);
    assert.ok(c.reasons.some((x) => x.check === "cutout"));
    assert.equal(c.reasons.find((x) => x.check === "holes")?.source, "decision");
  }
});

test("native alpha keeps the model's own mask where colour matting would differ: a transparent band across the subject stays transparent", async () => {
  // The model's alpha clears the plain background and a band across the subject's middle, whose
  // colours are the subject's own: matting by colour would keep the band opaque.
  const banded = (r: Raster): Raster => {
    const out = cutOut(r);
    for (let y = Math.round(SIZE * 0.55); y < Math.round(SIZE * 0.65); y++)
      for (let x = 0; x < SIZE; x++) out.data[(y * SIZE + x) * 4 + 3] = 0;
    return out;
  };
  const native = await staged(nativeRoutes, () => banded(drawSubject(SIZE)));
  const matted = await staged(nativeRoutes, () => drawSubject(SIZE));
  const delivered = (s: Awaited<ReturnType<typeof staged>>) =>
    s.run.candidates.map((c) => decodePng(new Uint8Array(readFileSync(join(s.runDir, c.file)))));
  assert.equal(native.run.candidates.length, 4);
  for (const [i, image] of delivered(native).entries()) {
    assert.equal(native.run.candidates[i]!.provenance.parameters["alphaPath"], "native-alpha");
    assert.ok(rowGap(image), "the band the model made transparent is transparent");
  }
  for (const image of delivered(matted)) assert.ok(!rowGap(image), "matting keeps the band");
});

test("an opaque answer to the transparent ask is matted by stage, records matting and fails no output check; cutout and holes judge every candidate", async () => {
  const { run, images, cutouts, holes } = await staged(nativeRoutes, () => drawSubject(SIZE));
  for (const r of images) assert.equal(askedBackground(r), "transparent");
  assert.equal(run.candidates.length, 4);
  assert.equal(cutouts, 4);
  assert.equal(holes, 4);
  for (const c of run.candidates) {
    assert.equal(c.provenance.parameters["alphaPath"], "matting");
    assert.deepEqual(c.provenance.parameters["matteBackgrounds"], ["#f5f3ee"]);
    assert.equal(c.reasons.find((x) => x.check === ALPHA_PATH_CHECK)?.passed, true);
    assert.ok(!c.reasons.some((x) => x.check === "output-settings" && !x.passed));
    assert.ok(c.reasons.some((x) => x.check === "cutout"));
    assert.equal(c.reasons.find((x) => x.check === "holes")?.source, "decision");
  }
});

test("Nano Banana 3 asks natively by default; with nativeAlpha off, stage asks no background and mattes as before", async () => {
  assert.equal(defaultRoutes.still.nativeAlpha, true);
  const off: Routes = {
    ...defaultRoutes,
    still: { ...defaultRoutes.still, nativeAlpha: false },
  };
  const { run, images, holes } = await staged(off, () => drawSubject(SIZE));
  for (const r of images) assert.equal(askedBackground(r), undefined);
  assert.equal(holes, 0);
  for (const c of run.candidates) {
    assert.equal(c.provenance.parameters["alphaPath"], undefined);
    assert.equal(c.provenance.parameters["nativeAlphaAsked"], undefined);
    assert.ok(!c.reasons.some((x) => x.check === ALPHA_PATH_CHECK || x.check === "holes"));
  }
});

test("gpt-image-2, which refuses a transparent background, asks exactly as before even with nativeAlpha set", async () => {
  const gpt = (nativeAlpha?: boolean): Routes => ({
    ...defaultRoutes,
    still: resolveRoute(
      {
        roles: {},
        routes: {
          still: {
            provider: GATEWAY,
            model: "openai/gpt-image-2",
            ...(nativeAlpha !== undefined && { nativeAlpha }),
          },
        },
      },
      "still",
      [{ id: GATEWAY, adapter: gatewayAdapter }],
    ),
  });
  const before = await staged(gpt(), () => drawSubject(SIZE));
  const asked = await staged(gpt(true), () => drawSubject(SIZE));
  // As before #1013: no `holes` call planned or made, no alpha-path record (Nano Banana 3 plans one).
  const ops = (r: Routes) =>
    stillGenerator.planCandidate(still, before.profile, r).map((p) => p.operation);
  assert.deepEqual(ops(gpt(true)), ["still", "cutout", "vision"]);
  assert.deepEqual(ops(nativeRoutes), ["still", "cutout", "holes", "vision"]);
  for (const c of [...before.run.candidates, ...asked.run.candidates]) {
    assert.equal(c.provenance.parameters["alphaPath"], undefined);
    assert.ok(!c.reasons.some((x) => x.check === ALPHA_PATH_CHECK || x.check === "holes"));
  }
  assert.equal(before.holes + asked.holes, 0);
  assert.ok(before.images.length > 0);
  assert.equal(before.run.candidates.length, 4);
  assert.deepEqual(asked.images, before.images);
  for (const r of asked.images) {
    assert.deepEqual(r.providerOptions, {
      openai: { quality: "high", background: "opaque", outputFormat: "png" },
    });
    assert.equal(r.languageImage, undefined);
  }
  assert.deepEqual(
    asked.run.candidates.map((c) => [c.sha256, c.reasons]),
    before.run.candidates.map((c) => [c.sha256, c.reasons]),
  );
});

test("a still's holes check flags at the profile's holeCutoff and shows the frame the matte read", async () => {
  // A regridded frame whose cells were not square, 64 columns by 60 rows, its bottom row red.
  const unmatted = createRaster(64, 60);
  for (let x = 0; x < 64; x++) unmatted.data.set([255, 0, 0, 255], (59 * 64 + x) * 4);
  const seen: Array<Array<{ bytes: Uint8Array }>> = [];
  const call = {
    decide: async (_op: string, _prompt: string, images: Array<{ bytes: Uint8Array }>) => {
      seen.push(images);
      const answer = { type: "boolean", probability: 0.6 };
      return {
        result: { answer },
        record: { model: "m", requestId: "r", costUsd: 0 },
      };
    },
  } as unknown as Caller;
  const at = async (holeCutoff: number) =>
    (
      await judgeHoles(call, "a den", [unmatted], [createRaster(64, 60)], {
        holeMinShare: 0,
        holeCutoff,
      })
    )[0]!.passed;
  assert.deepEqual([await at(0.5), await at(0.8)], [false, true]);
  // Both views at one size, the before view's last row the frame's own red one.
  const [before, after] = seen[0]!.map((i) => decodePng(i.bytes));
  assert.deepEqual([before!.width, before!.height], [after!.width, after!.height]);
  const last = (before!.height - 1) * before!.width * 4;
  assert.deepEqual([...before!.data.subarray(last, last + 4)], [255, 0, 0, 255]);
});

test("under pixel rendering, a still regridded onto non-square cells keeps its bottom row in the holes request's before view", async () => {
  // Art 24 columns by 22 rows on cells 21.33 wide and 23.27 tall: a square image on a non-square
  // grid, the art's bottom row red across its whole width.
  const art = pixelSprite(24, 3);
  const rows = 22;
  const red = [255, 0, 0, 255];
  const image = createRaster(512, 512);
  for (let y = 0; y < 512; y++)
    for (let x = 0; x < 512; x++) {
      const [ax, ay] = [Math.floor((x * 24) / 512), Math.floor((y * rows) / 512)];
      const px =
        ay === rows - 1 ? red : [...art.data.subarray((ay * 24 + ax) * 4, (ay * 24 + ax) * 4 + 4)];
      image.data.set(px, (y * 512 + x) * 4);
    }
  const w = await syntheticWorld();
  const profile: TargetProfile = { ...w.profile, style: { rendering: "pixel" } };
  approveProfile(profile, { targetDir: w.targetDir });
  const provider = scriptedProvider({
    drawFrame: () => image,
    cutout: () => 0.1,
  });
  const { run } = await stage({
    spec: still,
    specDir: w.dir,
    bible: w.bible,
    bibleDir: w.bibleDir,
    profile,
    routes: nativeRoutes,
    provider,
    providerName: "scripted",
    generators: imageGenerators,
    runsDir: w.runsDir,
    candidates: 1,
  });
  const steps = run.candidates[0]!.provenance.steps ?? [];
  assert.equal(steps[0]?.op, "regrid");
  const cells = (steps[0]!.report!["grid"] as { cells: { columns: number; rows: number } }).cells;
  assert.deepEqual(cells, { columns: 24, rows });
  const holes = provider.calls.flatMap((c) =>
    c.kind === "decide" && c.request.operation === "holes" ? [c.request] : [],
  );
  assert.equal(holes.length, 1);
  const [before, after] = holes[0]!.images.map((i) => decodePng(i.bytes));
  // The before view is the regridded frame the matte read, at the matte's size and shape (24 by
  // 22 cells, not the model's square image): every row, the red one last.
  assert.deepEqual([before!.width, before!.height], [after!.width, after!.height]);
  assert.ok(
    Math.abs(before!.width / before!.height - 24 / rows) < 0.02,
    `${before!.width}x${before!.height}`,
  );
  const last = (before!.height - 1) * before!.width * 4;
  for (let x = 0; x < before!.width; x++)
    assert.deepEqual([...before!.data.subarray(last + x * 4, last + x * 4 + 4)], red, `x ${x}`);
});
