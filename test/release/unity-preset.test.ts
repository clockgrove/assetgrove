import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { writeToTarget, type TargetWrite } from "../../src/handoff.ts";
import { HandoffCheckError } from "../../src/handoff/presets/index.ts";
import { metaProblems, unityPreset } from "../../src/handoff/presets/unity.ts";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import type { AssetSpec, Provenance, TargetProfile } from "../../src/types.ts";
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

const META = "Assets/Sprites/fern/shelter.png.meta";
// biome-ignore lint/suspicious/noExplicitAny: an untyped YAML document
type Doc = any;

function handoff(
  targetDir: string,
  image: { width: number; height: number },
  fields: Record<string, unknown>,
  spec: AssetSpec = shelterSpec,
  options: Record<string, unknown> = { pixelsPerUnit: 16 },
): TargetWrite {
  const profile: TargetProfile = syntheticProfile({
    handoff: [{ preset: "unity", options }],
    style: { edges: "crisp" },
  });
  profile.layout = {
    media: "Assets/Sprites/{{spec.assetId}}/{{spec.animationFamily}}.{{output.extension}}",
    manifest: "Assets/Sprites/{{spec.assetId}}/{{spec.animationFamily}}.json",
  };
  delete profile.validator;
  return {
    profile,
    spec,
    bibleVersion: "v1",
    output: {
      bytes: encodePng(createRaster(image.width, image.height)),
      mediaType: "image/png",
      extension: "png",
      fields,
    },
    provenance,
    run: { runId: "r1", candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" },
    targetDir,
  };
}

const strip = (count: number) => ({
  frames: { width: 16, height: 8, count, durationMs: 120 },
  anchor: { x: 4, y: 6 },
});
const target = () => mkdtemp(join(tmpdir(), "assetgrove-unity-"));
const meta = async (dir: string): Promise<Doc> =>
  parse(await readFile(join(dir, META), "utf8")).TextureImporter;

test("a strip's .meta slices one pinned sprite per frame with pixel-art import settings", async () => {
  const dir = await target();
  const r = await writeToTarget(handoff(dir, { width: 64, height: 8 }, strip(4)));
  assert.deepEqual(r.handoff[0]!.files, [META]);
  const importer = await meta(dir);
  assert.equal(importer.spriteMode, 2);
  assert.equal(importer.spritePixelsToUnits, 16);
  assert.equal(importer.textureSettings.filterMode, 0);
  assert.equal(importer.platformSettings[0].textureCompression, 0);
  const sprites: Doc[] = importer.spriteSheet.sprites;
  assert.deepEqual(
    sprites.map((s) => [s.name, s.rect.x, s.rect.y, s.rect.width, s.alignment]),
    [0, 1, 2, 3].map((i) => [`fern_00${i}`, i * 16, 0, 16, 9]),
  );
  assert.deepEqual(sprites[0].pivot, { x: 0.25, y: 0.25 });
  assert.equal(importer.spriteSheet.nameFileIdTable.fern_000, sprites[0].internalID);
});

test("a re-hand-off keeps the GUID, sprite IDs and Unity's own keys, from a CRLF .meta", async () => {
  const dir = await target();
  await writeToTarget(handoff(dir, { width: 64, height: 8 }, strip(4)));
  const first = parse(await readFile(join(dir, META), "utf8"));
  // Unity re-serialises the file: another line ending and a key the preset does not own.
  const text = (await readFile(join(dir, META), "utf8")).replace(
    "  userData:",
    "  spriteTessellationDetail: -1\n  userData:",
  );
  await writeFile(join(dir, META), text.replaceAll("\n", "\r\n"));
  await writeToTarget(handoff(dir, { width: 96, height: 8 }, strip(6)));
  const second = parse(await readFile(join(dir, META), "utf8"));
  assert.equal(second.guid, first.guid);
  assert.equal(second.TextureImporter.spriteTessellationDetail, -1);
  const ids = (doc: Doc) =>
    doc.TextureImporter.spriteSheet.sprites.map((s: Doc) => [s.internalID, s.spriteID]);
  assert.equal(ids(second).length, 6);
  assert.deepEqual(ids(second).slice(0, 4), ids(first));
});

test("a setting the developer changed is refused before anything is written", async () => {
  const dir = await target();
  await writeToTarget(handoff(dir, { width: 64, height: 8 }, strip(4)));
  const edited = (await readFile(join(dir, META), "utf8")).replace(
    "spritePixelsToUnits: 16",
    "spritePixelsToUnits: 32",
  );
  await writeFile(join(dir, META), edited);
  await assert.rejects(
    writeToTarget(handoff(dir, { width: 96, height: 8 }, strip(6))),
    (e: unknown) =>
      e instanceof HandoffCheckError &&
      e.problems.some(
        (p) => p.problem.startsWith("conflict:") && p.problem.includes("spritePixelsToUnits"),
      ),
  );
  assert.equal(await readFile(join(dir, META), "utf8"), edited);
});

test("a tile sheet's .meta has one centred sprite per grid cell, rows from the top", async () => {
  const dir = await target();
  const spec: AssetSpec = { kind: "still", assetId: "fern", animationFamily: "shelter" };
  const grid = { cellWidth: 8, cellHeight: 8, columns: 2, rows: 2, margin: 1, spacing: 2 };
  await writeToTarget(handoff(dir, { width: 20, height: 20 }, { layout: "plain", grid }, spec));
  const sprites: Doc[] = (await meta(dir)).spriteSheet.sprites;
  assert.deepEqual(
    sprites.map((s) => [s.name, s.rect.x, s.rect.y, s.alignment]),
    [
      ["fern_r0c0", 1, 11, 0],
      ["fern_r0c1", 11, 11, 0],
      ["fern_r1c0", 1, 1, 0],
      ["fern_r1c1", 11, 1, 0],
    ],
  );
});

test("a still is one sprite of the whole image, pivoted at the bottom centre by default", async () => {
  const dir = await target();
  const spec: AssetSpec = { kind: "still", assetId: "fern", animationFamily: "shelter" };
  await writeToTarget(handoff(dir, { width: 10, height: 12 }, {}, spec, {}));
  const importer = await meta(dir);
  assert.equal(importer.spritePixelsToUnits, 100);
  assert.deepEqual(
    importer.spriteSheet.sprites.map((s: Doc) => [s.name, s.rect, s.pivot]),
    [["fern", { serializedVersion: 2, x: 0, y: 0, width: 10, height: 12 }, { x: 0.5, y: 0 }]],
  );
});

test("the check refuses a .meta whose GUID or sprite IDs are broken", async () => {
  const dir = await target();
  await writeToTarget(handoff(dir, { width: 64, height: 8 }, strip(4)));
  const text = await readFile(join(dir, META), "utf8");
  const doc = parse(text);
  const owned = {
    textureType: 8,
    spriteMode: 2,
    spritePixelsToUnits: 16,
    filterMode: 0,
    enableMipMap: 0,
    nPOTScale: 0,
    alphaIsTransparency: 1,
    textureCompression: 0,
    sprites: doc.TextureImporter.spriteSheet.sprites.map((s: Doc) => ({
      name: s.name,
      rect: { x: s.rect.x, y: s.rect.y, width: s.rect.width, height: s.rect.height },
      alignment: s.alignment,
      pivot: s.pivot,
    })),
  };
  assert.deepEqual(metaProblems(META, text, owned), []);
  const sprites: Doc[] = doc.TextureImporter.spriteSheet.sprites;
  const keys = (t: string) => metaProblems(META, t, owned).map((p) => p.key);
  assert.deepEqual(keys(text.replace(/guid: [0-9a-f]{32}/, "guid: 1234")), ["guid"]);
  const twice = text.replace(
    `spriteID: ${sprites[1].spriteID}`,
    `spriteID: ${sprites[0].spriteID}`,
  );
  assert.deepEqual(keys(twice), ["spriteID"]);
});

/** Hands off a 4-frame strip, edits its .meta with `edit`, then hands off `count` frames. */
async function rehandoff(edit: (text: string) => string, count = 6) {
  const dir = await target();
  await writeToTarget(handoff(dir, { width: 64, height: 8 }, strip(4)));
  await writeFile(join(dir, META), edit(await readFile(join(dir, META), "utf8")));
  await writeToTarget(handoff(dir, { width: count * 16, height: 8 }, strip(count)));
  return readFile(join(dir, META), "utf8");
}

test("a re-hand-off keeps a sprite's Sprite Editor data", async () => {
  const text = await rehandoff((t) =>
    t.replace("      border:\n        x: 0", "      border:\n        x: 3"),
  );
  assert.equal(parse(text).TextureImporter.spriteSheet.sprites[0].border.x, 3);
});

test("a re-hand-off keeps 64-bit IDs exactly", async () => {
  const wide = "-1284718393412879713";
  const text = await rehandoff((t) =>
    t
      .replace("internalIDToNameTable: []", `internalIDToNameTable:\n  - first: { 213: ${wide} }`)
      .replace(/(name: fern_000\n(?:.*\n)*?\s+internalID: )\d+/, `$1${wide}`)
      .replace(/(fern_000: )\d+/, `$1${wide}`),
  );
  const importer = parse(text, { intAsBigInt: true }).TextureImporter;
  assert.equal(importer.spriteSheet.sprites[0].internalID, BigInt(wide));
  assert.equal(importer.internalIDToNameTable[0].first[213], BigInt(wide));
});

test("a re-hand-off refuses to replace the developer's own userData", async () => {
  await assert.rejects(
    rehandoff((t) => t.replace(/userData: .*/, "userData: my-tool-data"), 4),
    (e: unknown) =>
      e instanceof HandoffCheckError &&
      e.problems.length === 1 &&
      e.problems[0]!.problem.startsWith("conflict:"),
  );
});

test("a pivot Unity re-serialises as a float32 is no conflict", async () => {
  const tall = (count: number) => ({
    frames: { width: 16, height: 24, count, durationMs: 120 },
    anchor: { x: 8, y: 20 },
  });
  const dir = await target();
  await writeToTarget(handoff(dir, { width: 64, height: 24 }, tall(4)));
  const text = await readFile(join(dir, META), "utf8");
  await writeFile(join(dir, META), text.replace(/y: 0\.16666\d+/g, "y: 0.16666667"));
  await writeToTarget(handoff(dir, { width: 64, height: 24 }, tall(4)));
});

test("a model writes nothing and warns when the Unity project lacks glTFast", async () => {
  const dir = await target();
  await mkdir(join(dir, "Packages"));
  await writeFile(join(dir, "Packages/manifest.json"), '{"dependencies":{}}');
  const ctx = {
    profile: syntheticProfile(),
    context: { spec: { assetId: "crate" }, output: { path: "Assets/crate.glb", extension: "glb" } },
    manifestRel: "m.json",
  };
  const read = async (p: string) => readFile(join(dir, p)).catch(() => undefined);
  const options = { project: "" };
  assert.deepEqual(await unityPreset.write(ctx, options, read), []);
  const said = await unityPreset.warnings!(ctx, options, read);
  assert.equal(said.length, 1);
  assert.ok(said[0]!.includes("com.unity.cloud.gltfast"));
  await writeFile(
    join(dir, "Packages/manifest.json"),
    '{"dependencies":{"com.unity.cloud.gltfast":"6.0.0"}}',
  );
  assert.deepEqual(await unityPreset.warnings!(ctx, options, read), []);
});
