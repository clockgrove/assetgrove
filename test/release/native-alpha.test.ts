/**
 * Stage's cut-out still asks a route whose model draws transparency for it and keeps the
 * returned alpha, matting only an opaque answer; each candidate records its path. Other routes ask for a flat ground.
 */
import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { DecisionRequest, ImageRequest } from "../../src/gateway/provider.ts";
import {
  ALPHA_PATH_CHECK,
  imageGenerators,
  judgeHoles,
  stillGenerator,
} from "../../src/generators/image.ts";
import type { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, decodePng } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { stage } from "../../src/loop.ts";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
import { defaultRoutes, resolveRoute } from "../../src/routes.ts";
import type { Routes } from "../../src/routes.ts";
import type { AssetSpec, TargetProfile } from "../../src/types.ts";
import { pixelSprite } from "../fixtures/pixel-art.ts";
import { drawSubject, scriptedProvider, syntheticWorld } from "../fixtures/synthetic.ts";

const still: AssetSpec = { kind: "still", assetId: "den", animationFamily: "idle" };
const GATEWAY = "vercel-ai-gateway";
/** The size both routes ask (1K, 1024x1024), so each image matches what its call asked. */
const SIZE = 1024;

/** The background a scripted image request's Gemini `responseFormat` image entry asks, if any. */
function askedBackground(request: ImageRequest): unknown {
  const formats = request.providerOptions?.["google"]?.["responseFormat"];
  return Array.isArray(formats) ? formats.find((f) => f.type === "image")?.background : undefined;
}

/** The synthetic subject with its plain background made transparent, as a model draws it cut out. */
function cutOut(r: Raster): Raster {
  for (let i = 0; i < r.data.length; i += 4)
    if (r.data[i] === 245 && r.data[i + 1] === 243 && r.data[i + 2] === 238) r.data[i + 3] = 0;
  return r;
}

async function staged(
  routes: Routes,
  draw: (request: ImageRequest) => Raster,
  options: { style?: TargetProfile["style"]; candidates?: number; background?: string } = {},
) {
  const w = await syntheticWorld();
  const profile: TargetProfile = { ...w.profile, ...(options.style && { style: options.style }) };
  approveProfile(profile, { targetDir: w.targetDir });
  // Each image is checked against what its call asked.
  const provider = scriptedProvider({
    drawFrame: (_f, q) => draw(q),
    cutout: () => 0.1,
    reported: options.background ? { background: options.background } : {},
  });
  const { run, runDir } = await stage({
    ...{ spec: still, specDir: w.dir, bible: w.bible, bibleDir: w.bibleDir, profile, routes },
    ...{ provider, providerName: "scripted", generators: imageGenerators, runsDir: w.runsDir },
    // Two seeds exercise per-candidate checks without repeating the same 1K mask four times.
    candidates: options.candidates ?? 2,
  });
  const images = provider.calls.flatMap((c) => (c.kind === "image" ? [c.request] : []));
  const decided = (operation: string) =>
    provider.calls.flatMap((c) =>
      c.kind === "decide" && c.request.operation === operation ? [c.request] : [],
    );
  const [cutouts, holes] = [decided("cutout").length, decided("holes").length];
  return { run, runDir, profile, images, cutouts, holes, holeRequests: decided("holes") };
}

/** Every candidate is judged by `cutout` and `holes` and records its alpha path. */
function judgedEvery(s: Awaited<ReturnType<typeof staged>>, path: string): void {
  assert.equal(s.run.candidates.length, 2);
  assert.deepEqual([s.cutouts, s.holes], [2, 2]);
  for (const c of s.run.candidates) {
    assert.equal(c.provenance.parameters["alphaPath"], path);
    assert.equal(c.reasons.find((x) => x.check === ALPHA_PATH_CHECK)?.passed, true);
    assert.ok(c.reasons.some((x) => x.check === "cutout"));
    assert.equal(c.reasons.find((x) => x.check === "holes")?.source, "decision");
  }
}

/** Whether a delivered image has a row inside its subject's rows with no opaque pixel. */
function rowGap(r: Raster): boolean {
  const opaque = Array.from({ length: r.height }, (_, y) =>
    r.data.subarray(y * r.width * 4, (y + 1) * r.width * 4).some((a, i) => i % 4 === 3 && a >= 128),
  );
  const [first, last] = [opaque.indexOf(true), opaque.lastIndexOf(true)];
  return opaque.slice(first, last + 1).includes(false);
}

const nativeRoutes = { ...defaultRoutes, still: { ...defaultRoutes.still, nativeAlpha: true } };

test("on a route that draws transparency, stage asks for it, keeps the returned alpha and records native alpha; cutout and holes judge every candidate", async () => {
  const s = await staged(nativeRoutes, (r) =>
    askedBackground(r) === "transparent" ? cutOut(drawSubject(SIZE)) : drawSubject(SIZE),
  );
  assert.ok(s.images.length > 0);
  for (const r of s.images) assert.equal(askedBackground(r), "transparent");
  judgedEvery(s, "native-alpha");
  for (const c of s.run.candidates) {
    const p = c.provenance.parameters;
    assert.equal(p["nativeAlphaAsked"], true);
    assert.deepEqual(p["matteBackgrounds"], [null]);
    const call = c.provenance.calls.find((k) => k.operation === "still");
    assert.equal(call?.output?.requested.background, "transparent");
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
  const matted = await staged(nativeRoutes, () => drawSubject(SIZE), { candidates: 1 });
  const delivered = (s: Awaited<ReturnType<typeof staged>>) =>
    s.run.candidates.map((c) => decodePng(new Uint8Array(readFileSync(join(s.runDir, c.file)))));
  assert.equal(native.run.candidates.length, 2);
  for (const [i, image] of delivered(native).entries()) {
    assert.equal(native.run.candidates[i]!.provenance.parameters["alphaPath"], "native-alpha");
    assert.ok(rowGap(image), "the band the model made transparent is transparent");
  }
  for (const image of delivered(matted)) assert.ok(!rowGap(image), "matting keeps the band");
});

test("an opaque answer to the transparent ask is matted by stage, records matting and fails no output check; cutout and holes judge every candidate", async () => {
  const s = await staged(nativeRoutes, () => drawSubject(SIZE));
  for (const r of s.images) assert.equal(askedBackground(r), "transparent");
  judgedEvery(s, "matting");
  for (const c of s.run.candidates) {
    assert.deepEqual(c.provenance.parameters["matteBackgrounds"], ["#f5f3ee"]);
    assert.ok(!c.reasons.some((x) => x.check === "output-settings" && !x.passed));
  }
});

test("Nano Banana 3 asks natively by default; with nativeAlpha off, stage asks no native background and mattes as before", async () => {
  assert.equal(defaultRoutes.still.nativeAlpha, true);
  const off: Routes = { ...defaultRoutes, still: { ...defaultRoutes.still, nativeAlpha: false } };
  const { run, images, holes } = await staged(off, () => drawSubject(SIZE));
  for (const r of images) assert.equal(askedBackground(r), undefined);
  assert.equal(holes, 0);
  for (const c of run.candidates) {
    assert.equal(c.provenance.parameters["alphaPath"], undefined);
    assert.equal(c.provenance.parameters["nativeAlphaAsked"], undefined);
    assert.ok(!c.reasons.some((x) => x.check === ALPHA_PATH_CHECK || x.check === "holes"));
  }
});

const opaqueRoutes = { ...defaultRoutes, still: { ...defaultRoutes.still, nativeAlpha: false } };

test("the matte records the returned cream ground when the model ignores the request", async () => {
  const { run } = await staged(opaqueRoutes, () => drawSubject(SIZE), { candidates: 1 });
  assert.deepEqual(run.candidates[0]!.provenance.parameters["matteBackgrounds"], ["#f5f3ee"]);
});

test("ground provenance repeats the sent hex across candidate seeds", async () => {
  const { run, images } = await staged(opaqueRoutes, () => drawSubject(SIZE), { candidates: 2 });
  assert.equal(run.candidates.length, 2);
  for (const [i, candidate] of run.candidates.entries()) {
    assert.ok(candidate.provenance.prompt.includes("#b87c70"));
    assert.equal(candidate.provenance.prompt, images[i]!.prompt);
  }
});

test("a flat route without transparency support, asks exactly as before even with nativeAlpha set", async () => {
  const gptRoute = {
    provider: GATEWAY,
    model: "example/flat",
    estimatedCostUsd: 1,
    providerOptions: { openai: { quality: "high", background: "opaque", outputFormat: "png" } },
  };
  const gpt = (nativeAlpha?: boolean): Routes => ({
    ...defaultRoutes,
    still: resolveRoute(
      { roles: {}, routes: { still: { ...gptRoute, ...(nativeAlpha && { nativeAlpha }) } } },
      "still",
      [{ id: GATEWAY, adapter: gatewayAdapter }],
    ),
  });
  const before = await staged(gpt(), () => drawSubject(SIZE));
  const asked = await staged(gpt(true), () => drawSubject(SIZE));
  // As without native alpha: no `holes` call planned or made, no alpha-path record (Nano Banana 3 plans one).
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
  assert.equal(before.run.candidates.length, 2);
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

test("a still's holes check flags at the profile's holeCutoff", async () => {
  const answer = { type: "boolean", probability: 0.6 };
  const record = { model: "m", requestId: "r", costUsd: 0 };
  const call = { decide: async () => ({ result: { answer }, record }) } as unknown as Caller;
  const frame = () => [createRaster(64, 60)];
  const at = async (holeCutoff: number) =>
    (await judgeHoles(call, "a den", frame(), frame(), { holeMinShare: 0, holeCutoff }))[0]!.passed;
  assert.deepEqual([await at(0.5), await at(0.8)], [false, true]);
});

test("under pixel rendering, a still regridded onto non-square cells keeps its bottom row in the holes request's before view", async () => {
  // Art 24 columns by 22 rows on cells 42.67 wide and 46.55 tall: a square image on a non-square
  // grid, the art's bottom row red across its whole width.
  const [art, rows, red] = [pixelSprite(24, 3), 22, [255, 0, 0, 255]];
  const image = createRaster(SIZE, SIZE);
  const cell = (v: number, n: number) => Math.floor((v * n) / SIZE);
  for (let i = 0; i < SIZE * SIZE; i++) {
    const [ax, ay] = [cell(i % SIZE, 24), cell(Math.floor(i / SIZE), rows)];
    const at = (ay * 24 + ax) * 4;
    image.data.set(ay === rows - 1 ? red : art.data.subarray(at, at + 4), i * 4);
  }
  const s = await staged(nativeRoutes, () => image, {
    style: { rendering: "pixel" },
    candidates: 1,
  });
  const steps = s.run.candidates[0]!.provenance.steps ?? [];
  assert.equal(steps[0]?.op, "regrid");
  const cells = (steps[0]!.report!["grid"] as { cells: { columns: number; rows: number } }).cells;
  assert.deepEqual(cells, { columns: 24, rows });
  assert.equal(s.holeRequests.length, 1);
  const [before, after] = s.holeRequests[0]!.images.map((i) => decodePng(i.bytes));
  // The before view is the regridded frame the matte read, at the matte's size and shape (24 by
  // 22 cells, not the model's square image): every row, the red one last.
  const { width, height } = before!;
  assert.deepEqual([width, height], [after!.width, after!.height]);
  assert.ok(Math.abs(width / height - 24 / rows) < 0.02, `${width}x${height}`);
  const last = (height - 1) * width * 4;
  for (let x = 0; x < width; x++)
    assert.deepEqual([...before!.data.subarray(last + x * 4, last + x * 4 + 4)], red, `x ${x}`);
});

test("a provider script with neither a holes nor a decide handler fails a holes decision, as before", async () => {
  const request = { operation: "holes" } as DecisionRequest;
  await assert.rejects(new ScriptedProvider({} as never).decide(request), /no decide answer/);
});

test("OpenAI-alpha keeps native pixels and mattes only opaque replies", async () => {
  const routes = {
    ...defaultRoutes,
    still: resolveRoute(
      { roles: { image: { provider: GATEWAY, model: "openai/gpt-image-2.6-flare" } }, routes: {} },
      "still",
      [{ id: GATEWAY, adapter: gatewayAdapter }],
    ),
  };
  for (const clear of [true, false]) {
    const s = await staged(routes, () => (clear ? cutOut(drawSubject(SIZE)) : drawSubject(SIZE)), {
      background: clear ? "transparent" : "opaque",
    });
    for (const c of s.run.candidates)
      assert.ok(!c.reasons.some((r) => r.check === "output-settings"));
    judgedEvery(s, clear ? "native-alpha" : "matting");
    for (const r of s.images)
      assert.equal(r.providerOptions?.["openai"]?.["background"], "transparent");
    for (const c of s.run.candidates)
      assert.deepEqual(c.provenance.parameters["matteBackgrounds"], [clear ? null : "#f5f3ee"]);
  }
});
