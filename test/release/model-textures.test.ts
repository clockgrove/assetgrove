import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { InputError } from "../../src/errors.ts";
import { createRaster, decodeImage, encodePng, getPixel } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { sha256 } from "../../src/request.ts";
import { coreModelChecks } from "../../src/model3d/core-checks.ts";
import { bufferViewBytes, parseGlb, writeGlb } from "../../src/model3d/glb.ts";
import { lodChain } from "../../src/model3d/lod/command.ts";
import { appendBufferView } from "../../src/model3d/lookdev/edit.ts";
import { measure } from "../../src/model3d/scene.ts";
import { sidesBeside } from "../../src/model3d/side-files.ts";
import { stageModel } from "../../src/source/model.ts";
import { parseSpriteGlb } from "../../src/sprite/render.ts";
import type { Provenance, TargetProfile } from "../../src/types.ts";
import { lodModel } from "../fixtures/lod.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

const spec = { kind: "prop-3d", assetId: "kit", heightM: 1 };
const profile = syntheticProfile({
  model3d: {
    format: "glb",
    units: "m",
    turntable: { sizePx: 64 },
    budgets: { triangles: 40000, textureMaxPx: 32, materials: 4, bones: 80, lods: 3 },
    lods: [{ level: 0, triangleRatio: 1, minScreenHeight: 0 }],
    tiers: { full: { textureMaxPx: 32 }, small: { textureMaxPx: 16 } },
  },
} as Partial<TargetProfile>);
const red = createRaster(32, 32);
for (let i = 0; i < red.data.length; i += 4) red.data.set([255, 0, 0, 255], i);
const png = encodePng(red);
const inline = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;

function model(uri?: string) {
  const glb = parseGlb(lodModel({ lat: 12, lon: 16, texturePx: 8 }));
  glb.json.images!.push(
    uri ? { uri } : { bufferView: appendBufferView(glb, png), mimeType: "image/png" },
  );
  glb.json.textures![0]!.source = 1;
  return writeGlb(glb);
}

function checkRed(bytes: Uint8Array) {
  assert.deepEqual(getPixel(decodeImage(bytes), 32, 32), [89, 0, 0, 255]);
}

async function source(uri?: string) {
  const input = {
    spec,
    profile,
    bytes: model(uri),
    path: "kit.glb",
    digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
  };
  const staged = await stageModel(input, ".");
  checkRed(staged.renders.find((r) => r.name === "front.png")!.bytes);
  assert.equal(staged.fields["textureMaxPx"], 32);
}
test("inline-source", () => source(inline));

async function chain(uri: string, files = false) {
  const dir = await mkdtemp(join(tmpdir(), "textures-"));
  const path = join(dir, "kit.glb");
  const bytes = model(uri);
  await writeFile(path, bytes);
  await mkdir(join(dir, "textures"));
  if (uri !== inline) await writeFile(join(dir, decodeURIComponent(uri)), png);
  const { run, runDir } = await lodChain({
    model: { path, bytes },
    spec,
    runsDir: dir,
    provenance: { calls: [], parameters: {}, bibleVersion: "v1" } as unknown as Provenance,
    profile: files
      ? { ...profile, model3d: { ...profile.model3d!, handoff: { lods: "files" } } }
      : profile,
  });
  const c = run.candidates[0];
  assert.ok(c, JSON.stringify(run.rejections));
  const tiers = (c.fields["chain"] as { tiers: { name: string; textureMaxPx: number }[] }).tiers;
  const file = (name: string) => readFile(join(runDir, "c1-lod", name));
  const side = (name: string) => c.sidecars!.find((s) => s.name === name)!;
  return {
    file,
    side,
    main: c.fields["textureMaxPx"],
    size: (name: string) => tiers.find((t) => t.name === name)!.textureMaxPx,
  };
}

test("inline-tier", async () => {
  const { file, size, main } = await chain(inline);
  assert.equal(size("small"), 16);
  const glb = parseGlb(await file("files/kit.small.glb"));
  const fitted = decodeImage(bufferViewBytes(glb, glb.json.images![1]!.bufferView!));
  assert.deepEqual([fitted.width, fitted.height], [16, 16]);
  assert.equal(measure(glb).textureMaxPx, 16);
  assert.equal(main, 32);
  checkRed(await file("tier-small.png"));
});
test("side-render", async () => {
  const { file } = await chain("a.png");
  checkRed(await file("lod0-front.png"));
  checkRed(await file("tier-small.png"));
});
test("encoded-name", async () => {
  const { size, main } = await chain("%61.png");
  assert.equal(size("full"), 32);
  assert.equal(main, 32);
});
test("nested-side", async () => {
  const { file } = await chain("textures/a.png");
  assert.deepEqual(new Uint8Array(await file("files/textures/a.png")), png);
  checkRed(await file("tier-small.png"));
});
test("tier-fields", async () => {
  for (const files of [false, true]) {
    const { file, side, size } = await chain("a.png", files);
    assert.equal(decodeImage(await file("files/small.a.png")).width, 16);
    assert.equal(size("small"), 16);
    assert.equal(side(files ? "kit.small.lod0.glb" : "kit.small.glb").extra!["textureMaxPx"], 16);
  }
});
test("kept-images", async () => {
  await source();
  const bytes = model("a.png");
  assert.throws(() => parseSpriteGlb(bytes), InputError);
  const reasons = await coreModelChecks({
    spec,
    profile,
    bytes,
    resources: { "a.png": new Uint8Array(4) },
  });
  assert.equal(reasons.find((r) => r.check === "budget-textureMaxPx")?.passed, false);
  const dir = await mkdtemp(join(tmpdir(), "outside-"));
  await mkdir(join(dir, "inside"));
  await writeFile(join(dir, "a.png"), png);
  const escaped = model("%2e%2e/a.png");
  assert.deepEqual(await sidesBeside(parseGlb(escaped), join(dir, "inside"), sha256(escaped)), []);
});
