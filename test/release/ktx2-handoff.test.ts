import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readdirSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { read } from "ktx-parse";
import { failureOutcome } from "../../src/commands/result.ts";
import { writeToTarget } from "../../src/handoff.ts";
import type { TargetWrite } from "../../src/handoff.ts";
import { decodeKtx2, KTX2_ENCODER, ktx2Texture } from "../../src/image/ktx2.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES, readDigitalSourceType } from "../../src/metadata.ts";
import type { Provenance } from "../../src/types.ts";
import { bareGitTarget } from "../fixtures/git.ts";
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

/** A 32x16 gradient with alpha, or when `noisy` an 8x8 noise sprite on a transparent 64x64. */
function image(noisy = false) {
  const r = createRaster(noisy ? 64 : 32, noisy ? 64 : 16);
  let n = 7;
  const next = () => (n = (n * 1103515245 + 12345) & 0x7fffffff) >> 16;
  for (let y = 0; y < (noisy ? 8 : 16); y++)
    for (let x = 0; x < (noisy ? 8 : 32); x++)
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
  // Git sends PNGs to LFS here and nothing else.
  bareGitTarget(targetDir);
  writeFileSync(join(targetDir, ".gitattributes"), "*.png filter=lfs diff=lfs merge=lfs -text\n");
  const profile = syntheticProfile({ textures } as never);
  delete profile.validator;
  profile.manifest = {
    ktx2: "{{output.ktx2}}",
    pngInSourceOnly: "{{output.masterInSourceOnly?}}",
  };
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
    run: {
      runId: "r1",
      candidateId: "c1",
      pickedAt: "2026-01-01T00:00:02.000Z",
    },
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
  return {
    entry: manifest.ktx2,
    texture: read(bytes),
    bytes,
    only: manifest.pngInSourceOnly,
  };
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

test("an opaque source not a multiple of 4 keeps its alpha channel in a padded KTX2", async () => {
  const opaque = createRaster(6, 5);
  for (let y = 0; y < 5; y++)
    for (let x = 0; x < 6; x++) setPixel(opaque, x, y, [x * 10, y * 10, 90, 255]);
  for (const mode of ["uastc", "etc1s"] as const) {
    const made = await ktx2Texture("opaque.ktx2", opaque, {
      mode,
      mipmaps: false,
      colorSpace: "srgb",
    });
    const t = read(made.bytes);
    // UASTC's RGBA channel (3); ETC1S's RGB slice (0) and its alpha slice (15).
    const channels = t.dataFormatDescriptor[0]?.samples.map((s) => s.channelType);
    assert.deepEqual(
      [t.pixelWidth, t.pixelHeight, channels],
      [8, 8, mode === "uastc" ? [3] : [0, 15]],
    );
    assert.ok(made.rmse <= made.maxRmse);
  }
});

test("a source smaller than one block is padded and stays within the error in each mode", async () => {
  // Padding that pulled the block's colours toward black refused these at the default limits.
  const ramp = createRaster(1, 3);
  for (let y = 0; y < 3; y++) setPixel(ramp, 0, y, [60, 90 + y * 12, 128, 255]);
  const dot = (rgba: [number, number, number, number]) => {
    const r = createRaster(1, 1);
    setPixel(r, 0, 0, rgba);
    return r;
  };
  const cases = [
    ["uastc", ramp],
    ["etc1s", dot([200, 120, 40, 255])],
    ["etc1s", dot([30, 200, 90, 128])],
  ] as const;
  for (const [mode, source] of cases) {
    const made = await ktx2Texture("small.ktx2", source, {
      mode,
      mipmaps: false,
      colorSpace: "srgb",
    });
    assert.ok(made.rmse <= made.maxRmse, `${mode}: ${made.rmse}`);
    const decoded = await decodeKtx2(made.bytes);
    assert.deepEqual([decoded.width, decoded.height], [4, 4]);
    for (let p = 0; p < 16; p++)
      if (p % 4 >= source.width || Math.floor(p / 4) >= source.height)
        assert.equal(decoded.data[p * 4 + 3], 0, `${mode}: padding pixel ${p} is transparent`);
  }
});

test("the same pixels and settings give a byte-identical KTX2", async () => {
  const textures = {
    formats: ["ktx2"],
    ktx2: { mode: "etc1s", mipmaps: true },
  };
  const [a, b] = [await written(textures), await written(textures)];
  assert.ok(a.bytes.equals(b.bytes));
  // The recorded encoder is the installed, exactly pinned package.
  const pkg = async (url: URL) => JSON.parse(await readFile(url, "utf8"));
  const installed = await pkg(new URL("../../package.json", import.meta.resolve("ktx2-encoder")));
  const pins = (await pkg(new URL("../../package.json", import.meta.url))).dependencies;
  assert.deepEqual(
    [KTX2_ENCODER.version, pins["ktx2-encoder"], a.entry.encoder],
    [installed.version, installed.version, `ktx2-encoder ${installed.version}`],
  );
});

test("a texture outside its error is refused, naming it, before anything is written", async () => {
  // The error is taken over the sprite, not diluted by its transparent margin.
  const { targetDir, write } = await handoff(
    { formats: ["png", "ktx2"], ktx2: { mode: "etc1s" } },
    true,
  );
  const refused = (name: string) => (e: unknown) =>
    failureOutcome(e).exitCode === 2 && String(e).includes(name);
  await assert.rejects(writeToTarget(write), refused("assets/source/fern/shelter.ktx2"));
  assert.deepEqual(readdirSync(targetDir).sort(), [".git", ".gitattributes"]);
  // An image the encoder cannot take is refused with its name and size.
  const wide = createRaster(16385, 1);
  const settings = {
    mode: "uastc",
    mipmaps: false,
    colorSpace: "srgb",
  } as const;
  await assert.rejects(
    ktx2Texture("wide.ktx2", wide, settings),
    refused("wide.ktx2: the KTX2 encoder could not encode the 16385x1"),
  );
});

test("with requireLfs, a KTX2 Git would not send to LFS is refused before writing", async () => {
  const { targetDir, write } = await handoff({ formats: ["png", "ktx2"] });
  await assert.rejects(
    writeToTarget({ ...write, requireLfs: true }),
    (e) => (e as { code?: string }).code === "lfs_required" && String(e).includes("shelter.ktx2"),
  );
  assert.deepEqual(readdirSync(targetDir).sort(), [".git", ".gitattributes"]);
});
