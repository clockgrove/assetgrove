import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readdirSync, realpathSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { read } from "ktx-parse";
import { failureOutcome } from "../../src/commands/result.ts";
import { writeToTarget } from "../../src/handoff.ts";
import type { TargetWrite } from "../../src/handoff.ts";
import { decodeKtx2, encodeKtx2 } from "../../src/image/ktx2.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES, readDigitalSourceType } from "../../src/metadata.ts";
import type { Provenance } from "../../src/types.ts";
import { shelterSpec, syntheticProfile } from "../fixtures/synthetic.ts";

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

/** A 32x16 gradient with alpha, or noise when `noisy`. */
function image(noisy = false) {
  const r = createRaster(32, 16);
  let n = 7;
  const next = () => (n = (n * 1103515245 + 12345) & 0x7fffffff) >> 16;
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 32; x++)
      setPixel(
        r,
        x,
        y,
        noisy ? [next() & 255, next() & 255, next() & 255, 255] : [x * 8, y * 16, 128, 200 + y],
      );
  return r;
}

async function handoff(textures: Record<string, unknown>, noisy = false) {
  const targetDir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-ktx2-")));
  const profile = syntheticProfile({ textures } as never);
  delete profile.validator;
  profile.manifest = { ktx2: "{{output.ktx2}}", pngInSourceOnly: "{{output.masterInSourceOnly?}}" };
  const write: TargetWrite = {
    profile,
    spec: shelterSpec,
    bibleVersion: "v1",
    output: {
      bytes: encodePng(image(noisy)),
      mediaType: "image/png",
      extension: "png",
      fields: {},
    },
    provenance,
    run: { runId: "r1", candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" },
    targetDir,
  };
  return { targetDir, write };
}

/** The hand-off's `output.ktx2` entry, its texture read by ktx-parse, and `masterInSourceOnly`. */
async function written(textures: Record<string, unknown>) {
  const { targetDir, write } = await handoff(textures);
  await writeToTarget(write);
  const manifest = JSON.parse(
    await readFile(join(targetDir, "assets/manifests/fern/shelter.json"), "utf8"),
  );
  const bytes = await readFile(join(targetDir, manifest.ktx2.path));
  return { entry: manifest.ktx2, texture: read(bytes), bytes, only: manifest.pngInSourceOnly };
}

test("a profile's KTX2 settings reach the texture written beside the PNG", async () => {
  const plain = await written({ formats: ["png", "ktx2"] });
  assert.deepEqual(
    [plain.entry.mode, plain.entry.mipmaps, plain.entry.colorSpace, plain.only],
    ["uastc", false, "srgb", undefined],
  );
  assert.ok(plain.entry.rmse <= plain.entry.maxRmse);
  assert.ok(plain.entry.path.endsWith("fern/shelter.ktx2"));
  // One level, Zstandard (2), the sRGB transfer function (2); the AI mark in its XMP entry.
  const t = plain.texture;
  assert.deepEqual(
    [t.levels.length, t.supercompressionScheme, t.dataFormatDescriptor[0]?.transferFunction],
    [1, 2, 2],
  );
  assert.equal(readDigitalSourceType(plain.bytes, "image/ktx2"), DIGITAL_SOURCE_TYPES.generated);

  const custom = await written({
    formats: ["ktx2"],
    ktx2: { mode: "etc1s", mipmaps: true, colorSpace: "linear" },
  });
  const c = custom.texture;
  // Mip levels, BasisLZ (1), the linear transfer function (1); the PNG stays the library's master.
  assert.ok(c.levels.length > 1);
  assert.deepEqual(
    [c.supercompressionScheme, c.dataFormatDescriptor[0]?.transferFunction, custom.only],
    [1, 1, true],
  );
});

test("the same pixels and settings give a byte-identical KTX2", async () => {
  const settings = { mode: "etc1s", mipmaps: true, colorSpace: "srgb" } as const;
  const a = await encodeKtx2(image(), settings);
  const b = await encodeKtx2(image(), settings);
  assert.ok(Buffer.from(a).equals(Buffer.from(b)));
  assert.equal((await decodeKtx2(a)).width, 32);
});

test("a texture outside its error is refused, naming it, before anything is written", async () => {
  const { targetDir, write } = await handoff(
    { formats: ["png", "ktx2"], ktx2: { mode: "etc1s", maxRmse: 0 } },
    true,
  );
  await assert.rejects(writeToTarget(write), (e) => {
    const outcome = failureOutcome(e);
    return outcome.exitCode === 2 && String(e).includes("assets/source/fern/shelter.ktx2");
  });
  assert.deepEqual(readdirSync(targetDir), []);
});
