import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { writeToTarget, type TargetWrite } from "../../src/handoff.ts";
import { HandoffCheckError } from "../../src/handoff/presets/index.ts";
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

/** Hands off a 4-frame strip, edits its .meta with `edit`, then hands off `count` frames. */
async function rehandoff(edit: (text: string) => string, count = 6) {
  const dir = await target();
  await writeToTarget(handoff(dir, { width: 64, height: 8 }, strip(4)));
  await writeFile(join(dir, META), edit(await readFile(join(dir, META), "utf8")));
  await writeToTarget(handoff(dir, { width: count * 16, height: 8 }, strip(count)));
  return readFile(join(dir, META), "utf8");
}

test("re-hand-off preserves Sprite Editor borders and exact 64-bit IDs", async () => {
  const wide = "-1284718393412879713";
  const text = await rehandoff((t) =>
    t
      .replace("      border:\n        x: 0", "      border:\n        x: 3")
      .replace("internalIDToNameTable: []", `internalIDToNameTable:\n  - first: { 213: ${wide} }`)
      .replace(/(name: fern_000\n(?:.*\n)*?\s+internalID: )\d+/, `$1${wide}`)
      .replace(/(fern_000: )\d+/, `$1${wide}`),
  );
  assert.equal(parse(text).TextureImporter.spriteSheet.sprites[0].border.x, 3);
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
