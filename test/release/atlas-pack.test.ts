import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { failureOutcome } from "../../src/commands/result.ts";
import { writeToTarget } from "../../src/handoff.ts";
import type { TargetWrite } from "../../src/handoff.ts";
import { PRESETS } from "../../src/handoff/presets/index.ts";
import type { AssetPreset, PresetRegistry } from "../../src/handoff/presets/index.ts";
import { createRaster, decodePng, encodePng, setPixel } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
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
};

function handoff(
  targetDir: string,
  which: keyof typeof SPECS,
  seed: number,
  w: number,
  options: Record<string, unknown>,
  count = 4,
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
    provenance,
    run: { runId: "r1", candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" },
    targetDir,
    source,
  };
}

const dir = () => mkdtemp(join(tmpdir(), "assetgrove-pack-"));
// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = any;
const readIndex = async (target: string): Promise<Doc> =>
  JSON.parse(await readFile(join(target, "atlas/sprites.json"), "utf8"));

test("the index places every frame on a page within the limit with its source pixels", async () => {
  const target = await dir();
  const options = { maxSize: 40, padding: 2 };
  const sources = new Map<string, ReturnType<typeof strip>>();
  for (const [which, seed] of [
    ["walk", 10],
    ["idle", 60],
    ["rock", 110],
  ] as const) {
    const write = handoff(target, which, seed, 16, options);
    sources.set(which === "rock" ? "rock-pose" : `fern-${which}`, write.source);
    await writeToTarget(write);
  }
  const doc = await readIndex(target);
  assert.ok(doc.textures.length > 1);
  assert.deepEqual(
    doc.animations["fern-walk"],
    [0, 1, 2, 3].map((i) => `fern-walk_00${i}`),
  );
  assert.deepEqual(Object.keys(doc.animations), ["fern-idle", "fern-walk"]);
  const names: string[] = [];
  for (const t of doc.textures) {
    const page = decodePng(await readFile(join(target, "atlas", t.image)));
    assert.deepEqual([page.width, page.height], [t.size.w, t.size.h]);
    assert.ok(page.width <= 40 && page.height <= 40);
    for (const f of t.frames) {
      names.push(f.filename);
      const m = /^(.+)_(\d+)$/.exec(f.filename);
      const source = sources.get(m ? m[1]! : f.filename)!;
      const i = m ? Number(m[2]) : 0;
      assert.equal(f.duration, m ? 90 : undefined);
      for (let y = 0; y < 8; y++)
        for (let x = 0; x < 16; x++) {
          const at = ((f.frame.y + y) * page.width + f.frame.x + x) * 4;
          const from = (y * source.r.width + i * 16 + x) * 4;
          assert.deepEqual(page.data.subarray(at, at + 4), source.r.data.subarray(from, from + 4));
        }
    }
  }
  assert.equal(names.length, 9);
  assert.equal(new Set(names).size, 9);
});

test("a frame exactly the page limit wide is packed; one pixel wider is refused with exit 2", async () => {
  const ok = await dir();
  await writeToTarget(handoff(ok, "walk", 10, 40, { maxSize: 40 }, 2));
  assert.deepEqual((await readIndex(ok)).textures[0].frames[0].frame.w, 40);
  const refused = await dir();
  await assert.rejects(
    writeToTarget(handoff(refused, "walk", 10, 41, { maxSize: 40 }, 2)),
    (e) => failureOutcome(e).exitCode === 2 && String(e).includes("fern-walk_000"),
  );
  assert.deepEqual(await readdir(refused), []);
});

test("the same hand-offs make the preset write byte-identical pages and index", async () => {
  // Core signs C2PA with per-signing bytes, so the files on disk differ; the preset's own output must not.
  const real = PRESETS.get("atlas-pack") as AssetPreset;
  const runs: string[][] = [];
  for (let n = 0; n < 2; n++) {
    const written: string[] = [];
    const registry: PresetRegistry = {
      presets: new Map([
        ...PRESETS,
        [
          "atlas-pack",
          {
            ...real,
            write: async (ctx, options, read) => {
              const files = await real.write(ctx, options, read);
              written.push(
                ...files.map((f) => `${f.path} ${Buffer.from(f.content).toString("hex")}`),
              );
              return files;
            },
          },
        ],
      ]),
    };
    const target = await dir();
    for (const [which, seed] of [
      ["walk", 10],
      ["rock", 110],
    ] as const) {
      await writeToTarget({ ...handoff(target, which, seed, 16, { maxSize: 40 }), registry });
    }
    runs.push(written);
  }
  assert.ok(runs[0]!.length > 2);
  assert.deepEqual(runs[0], runs[1]);
});

test("frames on a page are at least the padding apart", async () => {
  for (const padding of [0, 3]) {
    const target = await dir();
    for (const [which, seed] of [
      ["walk", 10],
      ["idle", 60],
    ] as const)
      await writeToTarget(handoff(target, which, seed, 16, { maxSize: 64, padding }));
    for (const t of (await readIndex(target)).textures) {
      const rs = t.frames.map((f: Doc) => f.frame);
      for (const a of rs)
        for (const b of rs) {
          if (a === b) continue;
          const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
          const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
          assert.ok(Math.max(gapX, gapY) >= padding, `padding ${padding}`);
        }
    }
  }
});
