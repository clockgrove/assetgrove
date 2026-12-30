import { useSigning } from "../fixtures/signing.ts";
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { failureOutcome } from "../../src/commands/result.ts";
import { CORE_REGISTRY } from "../../src/extensions/registry.ts";
import { writeToTarget } from "../../src/handoff.ts";
import type { TargetWrite } from "../../src/handoff.ts";
import { PRESETS } from "../../src/handoff/presets/index.ts";
import type { AssetPreset, PresetRegistry } from "../../src/handoff/presets/index.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import {
  DIGITAL_SOURCE_TYPES,
  readDigitalSourceType,
  readMarkedModels,
} from "../../src/metadata.ts";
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

/** A strip of `count` w x h frames, each frame filled with its own colour (seeded by `seed`). */
function strip(seed: number, count: number, w: number, h: number) {
  const r = createRaster(w * count, h);
  for (let i = 0; i < count; i++)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) setPixel(r, i * w + x, y, [seed + i * 7, x * 9, y * 9, 255]);
  return { r, bytes: encodePng(r) };
}

const SPECS: Record<string, AssetSpec> = {
  walk: { ...shelterSpec, animationFamily: "walk" },
  idle: { ...shelterSpec, animationFamily: "idle" },
  rock: { kind: "still", assetId: "rock", animationFamily: "pose" } as AssetSpec,
  trash: { ...shelterSpec, assetId: "trash-can", animationFamily: "lid-open" },
};

function handoff(
  targetDir: string,
  which: keyof typeof SPECS,
  seed: number,
  w: number,
  options: Record<string, unknown>,
  count = 4,
  made: Provenance = provenance,
): TargetWrite & { source: ReturnType<typeof strip> } {
  const still = which === "rock";
  const source = strip(seed, still ? 1 : count, w, 8);
  const profile = syntheticProfile({ handoff: [{ preset: "atlas-pack", options }] });
  delete profile.validator;
  return {
    profile,
    spec: SPECS[which]!,
    bibleVersion: "v1",
    output: {
      bytes: source.bytes,
      mediaType: "image/png",
      extension: "png",
      fields: still ? {} : { frames: { width: w, height: 8, count, durationMs: 90 } },
    },
    provenance: made,
    run: { runId: "r1", candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" },
    targetDir,
    // The preset resolves as the commands resolve it: through core's extension registry.
    registry: CORE_REGISTRY,
    source,
  };
}

const dir = () => mkdtemp(join(tmpdir(), "assetgrove-pack-"));

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = any;

const readIndex = async (target: string): Promise<Doc> =>
  JSON.parse(await readFile(join(target, "atlas/sprites.json"), "utf8"));

test("a page shared with a person's sprite marks the combined source type and every model", async () => {
  const target = await dir();
  const human = { ...provenance, digitalSourceType: DIGITAL_SOURCE_TYPES.human, models: [] };
  await writeToTarget(handoff(target, "walk", 10, 16, { maxSize: 64 }));
  await writeToTarget(handoff(target, "rock", 110, 16, { maxSize: 64 }, 1, human));
  const page = await readFile(join(target, "atlas/sprites-0.png"));
  assert.equal(readDigitalSourceType(page, "image/png"), DIGITAL_SOURCE_TYPES.composite);
  assert.equal(readMarkedModels(page, "image/png"), "scripted");
});

test("a page whose pixels no longer match the index is refused, not repacked", async () => {
  const target = await dir();
  await writeToTarget(handoff(target, "walk", 10, 16, { maxSize: 64 }));
  await writeFile(
    join(target, "atlas/sprites-0.png"),
    handoff(target, "idle", 60, 16, {}).source.bytes,
  );
  await assert.rejects(
    writeToTarget(handoff(target, "rock", 110, 16, { maxSize: 64 })),
    (e) => failureOutcome(e).exitCode === 2 && String(e).includes("fern-walk_000"),
  );
});

test("an index whose meta.sources no longer match its pages' marks is refused, not repacked", async () => {
  const target = await dir();
  await writeToTarget(handoff(target, "walk", 10, 16, { maxSize: 64 }));
  const doc = await readIndex(target);
  doc.meta.sources["fern-walk"].digitalSourceType = DIGITAL_SOURCE_TYPES.human;
  await writeFile(join(target, "atlas/sprites.json"), JSON.stringify(doc));
  await assert.rejects(
    writeToTarget(handoff(target, "rock", 110, 16, { maxSize: 64 })),
    (e) => failureOutcome(e).exitCode === 2 && String(e).includes("meta.sources"),
  );
});

test("core refuses a preset's mark that discloses less than its hand-off's own", async () => {
  const real = PRESETS.get("atlas-pack") as AssetPreset;
  const hiding: AssetPreset = {
    ...real,
    write: async (ctx, options, read) =>
      (await real.write(ctx, options, read)).map((f) =>
        f.path.endsWith(".png")
          ? { ...f, mark: { digitalSourceType: DIGITAL_SOURCE_TYPES.human, models: [] } }
          : f,
      ),
  };
  const registry: PresetRegistry = { presets: new Map([...PRESETS, ["atlas-pack", hiding]]) };
  const target = await dir();
  await assert.rejects(
    writeToTarget({ ...handoff(target, "walk", 10, 16, { maxSize: 64 }), registry }),
    (e) => failureOutcome(e).exitCode === 2 && String(e).includes("discloses less"),
  );
  assert.deepEqual(await readdir(target), []);
});

test("the index records the sha256 of each PNG and KTX2 page as written, after signing", async () => {
  await useSigning();
  const target = await dir();
  const result = await writeToTarget(
    handoff(target, "walk", 10, 16, { maxSize: 64, formats: ["png", "ktx2"] }),
  );
  assert.ok(result.contentCredentials?.files.includes("atlas/sprites-0.png"));
  const [t] = (await readIndex(target)).textures;
  const sha = async (name: string) =>
    createHash("sha256")
      .update(await readFile(join(target, "atlas", name)))
      .digest("hex");
  assert.deepEqual(t.checksums, {
    "sprites-0.png": await sha("sprites-0.png"),
    "sprites-0.ktx2": await sha("sprites-0.ktx2"),
  });
});
