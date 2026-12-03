import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CORE_REGISTRY } from "../../src/extensions/registry.ts";
import { writeToTarget } from "../../src/handoff.ts";
import type { TargetWrite } from "../../src/handoff.ts";
import { createRaster, decodePng, encodePng, setPixel } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { cli } from "../../src/testing/cli.ts";
import type { AssetSpec, Provenance } from "../../src/types.ts";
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

/** A strip of `count` 16x8 frames, each its own colour. */
function strip(seed: number, count: number) {
  const r = createRaster(16 * count, 8);
  for (let i = 0; i < count; i++)
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 16; x++) setPixel(r, i * 16 + x, y, [seed + i * 7, x * 9, y * 9, 255]);
  return encodePng(r);
}

const OPTIONS = { maxSize: 64, formats: ["png", "ktx2"] };

/** A target with two families of one sprite handed off through atlas-pack, and its profile file. */
async function packedTarget() {
  const target = await mkdtemp(join(tmpdir(), "assetgrove-atlas-check-"));
  const profile = syntheticProfile({ handoff: [{ preset: "atlas-pack", options: OPTIONS }] });
  delete profile.validator;
  for (const [family, seed] of [
    ["walk", 10],
    ["idle", 60],
  ] as const) {
    const write: TargetWrite = {
      profile,
      spec: { ...shelterSpec, animationFamily: family } as AssetSpec,
      bibleVersion: "v1",
      output: {
        bytes: strip(seed, 3),
        mediaType: "image/png",
        extension: "png",
        fields: { frames: { width: 16, height: 8, count: 3, durationMs: 90 } },
      },
      provenance,
      run: { runId: "r1", candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" },
      targetDir: target,
      registry: CORE_REGISTRY,
    };
    await writeToTarget(write);
  }
  const profilePath = join(target, "profile.json");
  await writeFile(profilePath, JSON.stringify(profile));
  const check = async () => {
    const result = await cli([
      "atlas",
      "check",
      "--target",
      target,
      "--profile",
      profilePath,
      "--json",
    ]);
    // biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
    const doc: any = JSON.parse(result.stdout);
    return { exitCode: result.code, doc };
  };
  return { target, check };
}

const codes = (doc: { problems?: Array<{ code: string; file: string; reference?: string }> }) =>
  (doc.problems ?? []).map((p) => [p.code, p.file, p.reference]);

test("atlas check passes a target's atlas as handed off, with no keys", async () => {
  const { check } = await packedTarget();
  const { exitCode, doc } = await check();
  assert.equal(exitCode, 0);
  assert.deepEqual(doc.sprites, ["fern-idle", "fern-walk"]);
  assert.deepEqual(doc.problems, []);
});

test("atlas check names a page file whose checksum differs from the index", async () => {
  const { target, check } = await packedTarget();
  const page = join(target, "atlas/sprites-0.png");
  // The same pixels written again by another tool: the frames hold, the file is not the one signed.
  await writeFile(page, encodePng(decodePng(await readFile(page))));
  const { exitCode, doc } = await check();
  assert.equal(exitCode, 6);
  assert.deepEqual(codes(doc), [["page_checksum_mismatch", "atlas/sprites-0.png", undefined]]);
});

test("atlas check names a frame whose pixels differ from its picked source", async () => {
  const { target, check } = await packedTarget();
  await writeFile(join(target, "assets/source/fern/walk.png"), strip(200, 3));
  const { exitCode, doc } = await check();
  assert.equal(exitCode, 6);
  assert.deepEqual(
    codes(doc),
    [0, 1, 2].map((i) => ["frame_source_mismatch", "atlas/sprites.json", `fern-walk_00${i}`]),
  );
});

test("atlas check names a KTX2 page that is missing or does not decode", async () => {
  const { target, check } = await packedTarget();
  const ktx2 = join(target, "atlas/sprites-0.ktx2");
  await rm(ktx2);
  assert.deepEqual(codes((await check()).doc), [
    ["ktx2_missing", "atlas/sprites-0.ktx2", undefined],
  ]);
  await writeFile(ktx2, "not a texture");
  assert.deepEqual(
    codes((await check()).doc).map(([code]) => code),
    ["page_checksum_mismatch", "ktx2_invalid"],
  );
});

test("atlas check names a picked sprite missing from the index", async () => {
  const { target, check } = await packedTarget();
  const index = join(target, "atlas/sprites.json");
  const doc = JSON.parse(await readFile(index, "utf8"));
  delete doc.animations["fern-idle"];
  for (const t of doc.textures)
    t.frames = t.frames.filter((f: { filename: string }) => !f.filename.startsWith("fern-idle"));
  await writeFile(index, JSON.stringify(doc));
  const { exitCode, doc: out } = await check();
  assert.equal(exitCode, 6);
  assert.deepEqual(codes(out), [["sprite_missing", "atlas/sprites.json", "fern-idle"]]);
});
