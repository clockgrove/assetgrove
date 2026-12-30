/** Three.js load test: a hand-off loads with Three.js's own loaders (scripts/three-load.ts). */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadHandoff } from "../../scripts/three-load.ts";
import { createExtensionContext } from "../../src/extension/context.ts";
import { CORE_REGISTRY } from "../../src/extensions/registry.ts";
import { writeToTarget } from "../../src/handoff.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { compressGlb, compressionSettings } from "../../src/model3d/compress.ts";
import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../../src/metadata.ts";
import type { Provenance } from "../../src/types.ts";
import { lodModel } from "../fixtures/lod.ts";
import { shelterSpec, syntheticProfile } from "../fixtures/synthetic.ts";
import { toneWav } from "../fixtures/wav.ts";

const provenance: Provenance = {
  digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
  generator: "sprite-strip",
  route: "scripted",
  models: ["scripted"],
  prompt: "a grey fox",
  parameters: {},
  requestIds: [],
  referenceHashes: [],
  bibleVersion: "synthetic-1",
  license: "MIT",
  providerTerms: [],
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:01.000Z",
  costUsd: 0,
  calls: [],
};

/** A strip with its atlas JSON and KTX2, atlas pages, a meshopt and KTX2 GLB, a WAV and its Ogg. */
async function buildHandoff(): Promise<string> {
  const targetDir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-three-")));
  const strip = createRaster(4 * 16, 16);
  for (let i = 0; i < 4; i++)
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 16; x++)
        setPixel(strip, i * 16 + x, y, [40 + i * 50, x * 15, y * 15, 255]);
  const profile = syntheticProfile({
    textures: { formats: ["png", "ktx2"] },
    handoff: [
      { preset: "atlas-json", options: {} },
      { preset: "atlas-pack", options: { maxSize: 32, formats: ["png", "ktx2"] } },
    ],
  } as never);
  delete profile.validator;
  const run = { runId: "r1", candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" };
  await writeToTarget({
    profile,
    spec: shelterSpec,
    bibleVersion: "v1",
    output: {
      bytes: encodePng(strip),
      mediaType: "image/png",
      extension: "png",
      fields: { frames: { width: 16, height: 16, count: 4, durationMs: 90 } },
    },
    provenance,
    run,
    targetDir,
    registry: CORE_REGISTRY,
  });
  const glb = await compressGlb(
    "orb.glb",
    lodModel({ texturePx: 32 }),
    compressionSettings(true, {}),
  );
  await writeFile(join(targetDir, "orb.glb"), glb.bytes);
  const wav = embedDigitalSourceType(
    toneWav({ length: 22050 }),
    "audio/wav",
    DIGITAL_SOURCE_TYPES.generated,
    { models: ["scripted"] },
  );
  await writeFile(join(targetDir, "chime.wav"), wav);
  const { audio } = createExtensionContext("test");
  await writeFile(join(targetDir, "chime.ogg"), (await audio.oggRendition(wav)).bytes);
  return targetDir;
}

let handoff: Promise<string> | undefined;
async function syntheticHandoff() {
  const source = await (handoff ??= buildHandoff());
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "three-copy-")));
  await cp(source, dir, { recursive: true });
  return dir;
}

test("every item of a synthetic hand-off loads with Three.js's loaders", async () => {
  const results = await loadHandoff(await syntheticHandoff());
  assert.deepEqual(
    results.filter((r) => !r.ok),
    [],
  );
  assert.deepEqual(
    results.map((r) => [r.item, r.loader]),
    [
      ["assets/source/fern/shelter.ktx2", "KTX2Loader"],
      ["assets/source/fern/shelter.png", "ImageBitmapLoader"],
      ["atlas/sprites.json", "atlas index"],
      ["chime.ogg", "AudioLoader"],
      ["chime.wav", "AudioLoader"],
      ["orb.glb", "GLTFLoader"],
    ],
  );
  assert.deepEqual(
    ["orb.glb", "atlas/sprites.json"].map((item) => results.find((r) => r.item === item)?.detail),
    [
      { meshes: 1, textures: 1, animations: 0 },
      { sheets: 4, pages: 8, frames: 4 },
    ], // 4 sheets: multi-pack
  );
});

test("an item that does not load fails, named with the loader's error", async () => {
  const dir = await syntheticHandoff();
  await writeFile(join(dir, "old.glb"), Buffer.from("glTF\x01\0\0\0\0\0\0\0", "latin1"));
  await writeFile(join(dir, "extra.webp"), "");
  const glb = await readFile(join(dir, "orb.glb"));
  const ktx2 = glb.indexOf("\xabKTX 20\xbb", 0, "latin1"); // the KTX2 texture's payload, not its header
  await writeFile(join(dir, "orb.glb"), glb.fill(0, ktx2 + 80, ktx2 + 380));
  assert.deepEqual(
    (await loadHandoff(dir)).filter((r) => !r.ok).map((r) => [r.item, r.loader, r.error]),
    [
      ["extra.webp", "none", "no Three.js loader here loads .webp files"],
      ["old.glb", "GLTFLoader", "THREE.GLTFLoader: Legacy binary file detected."],
      ["orb.glb", "GLTFLoader", "texture 0 did not load: Invalid typed array length: -1"],
    ],
  );
});

test("an atlas frame outside its page fails the index", async () => {
  const dir = await syntheticHandoff();
  const indexPath = join(dir, "atlas/sprites.json");
  const index = JSON.parse(await readFile(indexPath, "utf8"));
  index.textures[0].frames[0].frame.x = index.textures[0].size.w;
  await writeFile(indexPath, JSON.stringify(index));
  const failed = (await loadHandoff(dir)).filter((r) => !r.ok).map((r) => r.item);
  assert.deepEqual(failed, ["atlas/sprites.json"]);
});

const named = process.env["ASSETGROVE_THREE_HANDOFF"];
test("the hand-off ASSETGROVE_THREE_HANDOFF names loads", { skip: !named }, async () => {
  const results = await loadHandoff(named!);
  assert.ok(results.length > 0, `no item to load in ${named}`);
  assert.deepEqual(
    results.filter((r) => !r.ok),
    [],
  );
});
