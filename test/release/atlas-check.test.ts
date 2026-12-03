import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CORE_REGISTRY } from "../../src/extensions/registry.ts";
import { writeToTarget } from "../../src/handoff.ts";
import type { TargetWrite } from "../../src/handoff.ts";
import { encodeKtx2, texturesOf } from "../../src/image/ktx2.ts";
import { createRaster, decodePng, encodePng, setPixel } from "../../src/image/raster.ts";
import { sha256Hex } from "../../src/library/canonical.ts";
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
  return { target, profile, check };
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

test("atlas check names a KTX2 page that is missing", async () => {
  const { target, check } = await packedTarget();
  await rm(join(target, "atlas/sprites-0.ktx2"));
  const { exitCode, doc } = await check();
  assert.equal(exitCode, 6);
  assert.deepEqual(codes(doc), [["ktx2_missing", "atlas/sprites-0.ktx2", undefined]]);
});

test("atlas check names a KTX2 page that does not decode", async () => {
  const { target, check } = await packedTarget();
  await writeFile(join(target, "atlas/sprites-0.ktx2"), "not a texture");
  const { exitCode, doc } = await check();
  assert.equal(exitCode, 6);
  assert.deepEqual(codes(doc), [
    ["page_checksum_mismatch", "atlas/sprites-0.ktx2", undefined],
    ["ktx2_invalid", "atlas/sprites-0.ktx2", undefined],
  ]);
});

test("atlas check names a KTX2 page that decodes outside the error of its PNG page", async () => {
  const { target, profile, check } = await packedTarget();
  const page = decodePng(await readFile(join(target, "atlas/sprites-0.png")));
  const other = createRaster(page.width, page.height);
  for (let i = 0; i < other.data.length; i++) other.data[i] = 255 - page.data[i]!;
  const ktx2 = await encodeKtx2(other, texturesOf(profile as { textures?: unknown }).ktx2);
  await writeFile(join(target, "atlas/sprites-0.ktx2"), ktx2);
  // The index records the new file, so only the decoded pixels differ.
  const index = join(target, "atlas/sprites.json");
  const doc = JSON.parse(await readFile(index, "utf8"));
  doc.textures[0].checksums["sprites-0.ktx2"] = sha256Hex(ktx2);
  await writeFile(index, JSON.stringify(doc));
  const { exitCode, doc: out } = await check();
  assert.equal(exitCode, 6);
  assert.deepEqual(codes(out), [["ktx2_invalid", "atlas/sprites-0.ktx2", undefined]]);
});

test("atlas check names the KTX2 page as well when the PNG page is missing", async () => {
  const { target, check } = await packedTarget();
  await rm(join(target, "atlas/sprites-0.png"));
  await writeFile(join(target, "atlas/sprites-0.ktx2"), "not the signed texture");
  const { exitCode, doc } = await check();
  assert.equal(exitCode, 6);
  assert.deepEqual(codes(doc), [
    ["page_checksum_mismatch", "atlas/sprites-0.ktx2", undefined],
    ["page_missing", "atlas/sprites-0.png", undefined],
  ]);
});

test("atlas check does not call a still on a missing page a missing sprite", async () => {
  const { target, check } = await packedTarget();
  // fern-idle listed as a still of one frame, on the page that is then removed.
  const index = join(target, "atlas/sprites.json");
  const doc = JSON.parse(await readFile(index, "utf8"));
  delete doc.animations["fern-idle"];
  for (const t of doc.textures) {
    t.frames = t.frames.filter((f: { filename: string }) => !/^fern-idle_00[12]$/.test(f.filename));
    for (const f of t.frames) if (f.filename === "fern-idle_000") f.filename = "fern-idle";
  }
  await writeFile(index, JSON.stringify(doc));
  await rm(join(target, "atlas/sprites-0.png"));
  const { exitCode, doc: out } = await check();
  assert.equal(exitCode, 6);
  assert.deepEqual(codes(out), [["page_missing", "atlas/sprites-0.png", undefined]]);
});

test("atlas check names a strip frame dropped from the index", async () => {
  const { target, check } = await packedTarget();
  const index = join(target, "atlas/sprites.json");
  const doc = JSON.parse(await readFile(index, "utf8"));
  doc.animations["fern-idle"] = doc.animations["fern-idle"].filter(
    (n: string) => n !== "fern-idle_002",
  );
  for (const t of doc.textures)
    t.frames = t.frames.filter((f: { filename: string }) => f.filename !== "fern-idle_002");
  await writeFile(index, JSON.stringify(doc));
  const { exitCode, doc: out } = await check();
  assert.equal(exitCode, 6);
  assert.deepEqual(codes(out), [["sprite_missing", "atlas/sprites.json", "fern-idle_002"]]);
});

test("atlas check refuses a card's media outside the target", async () => {
  const { target, check } = await packedTarget();
  const path = join(target, "assets/source/fern/fern-walk.md");
  const text = await readFile(path, "utf8");
  assert.match(text, /^resource: .*$/m);
  await writeFile(path, text.replace(/^resource: .*$/m, "resource: ../../../../outside.png"));
  const { exitCode, doc } = await check();
  assert.equal(exitCode, 6);
  const [problem] = doc.problems;
  assert.equal(doc.problems.length, 1);
  assert.equal(problem.code, "source_unreadable");
  assert.match(problem.problem, /leaves the target directory/);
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

test("atlas check compares an entry that names its kinds only with those kinds' sprites", async () => {
  const { target, profile, check } = await packedTarget();
  // The strips are not this entry's to pack any more, so their changed source is not its problem.
  await writeFile(join(target, "assets/source/fern/walk.png"), strip(200, 3));
  const handoff = [{ preset: "atlas-pack", options: OPTIONS, kinds: ["still"] }];
  await writeFile(join(target, "profile.json"), JSON.stringify({ ...profile, handoff }));
  const { exitCode, doc } = await check();
  assert.equal(exitCode, 0);
  assert.deepEqual(doc.problems, []);
});
