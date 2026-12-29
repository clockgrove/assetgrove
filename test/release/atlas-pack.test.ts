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
import { blockAligned, decodeKtx2, rmse } from "../../src/image/ktx2.ts";
import { createRaster, decodePng, encodePng, getPixel, setPixel } from "../../src/image/raster.ts";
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

test("the index places every frame on a page within the limit with its source pixels", async () => {
  const target = await dir();
  const options = { maxSize: 40, padding: 2 };
  const sources = new Map<string, ReturnType<typeof strip>>();
  for (const [which, seed] of [
    ["walk", 10],
    ["idle", 60],
    ["rock", 110],
  ] as const) {
    // Five 16x8 frames per strip and a page of eight: fern-walk continues on a second page.
    const write = handoff(target, which, seed, 16, options, 5);
    sources.set(which === "rock" ? "rock-pose" : `fern-${which}`, write.source);
    await writeToTarget(write);
  }
  const doc = await readIndex(target);
  for (const id of ["fern-idle", "fern-walk"])
    assert.deepEqual(
      doc.animations[id],
      [0, 1, 2, 3, 4].map((i) => `${id}_00${i}`),
    );
  assert.deepEqual(Object.keys(doc.animations), ["fern-idle", "fern-walk"]);
  const pagesOf = (id: string) =>
    doc.textures.flatMap((t: Doc, n: number) =>
      t.frames.some((f: Doc) => f.filename.startsWith(`${id}_`)) ? [n] : [],
    );
  assert.deepEqual(pagesOf("fern-walk"), [0, 1]);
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
  assert.equal(names.length, 11);
  assert.equal(new Set(names).size, 11);
});

test("strips of different frame sizes and durations share a page, each frame keeping its own size and duration", async () => {
  const target = await dir();
  const a = handoff(target, "walk", 10, 16, {}, 2);
  a.output.fields = { frames: { width: 16, height: 16, count: 2, durationMs: 250 } };
  const b = handoff(target, "idle", 60, 32, {}, 2);
  b.output.fields = { frames: { width: 32, height: 12, count: 2, durationMs: 150 } };
  a.output.bytes = strip(1, 2, 16, 16).bytes;
  b.output.bytes = strip(2, 2, 32, 12).bytes;
  await writeToTarget(a);
  await writeToTarget(b);
  const doc = await readIndex(target);
  assert.equal(doc.textures.length, 1);
  const seen = doc.textures[0].frames.map((f: Doc) => [
    f.filename.split("_")[0],
    f.frame.w,
    f.frame.h,
    f.duration,
  ]);
  assert.deepEqual(seen.sort(), [
    ["fern-idle", 32, 12, 150],
    ["fern-idle", 32, 12, 150],
    ["fern-walk", 16, 16, 250],
    ["fern-walk", 16, 16, 250],
  ]);
});

test("a manifest template reads the spec's frame time, not the profile's", async () => {
  const target = await dir();
  const write = handoff(target, "walk", 10, 16, {}, 2);
  write.profile.handoff = [{ preset: "manifest" }];
  write.profile.manifest = { durationMs: "{{output.frames.durationMs}}" };
  write.output.fields = { frames: { width: 16, height: 8, count: 2, durationMs: 150 } };
  const { files } = await writeToTarget(write);
  const manifest = files.find((f) => f.endsWith(".json") && !f.includes("provenance"))!;
  assert.equal(JSON.parse(await readFile(join(target, manifest), "utf8")).durationMs, 150);
});

test("meta.sprites gives a hyphenated asset id and family back after a later hand-off repacks it", async () => {
  const target = await dir();
  await writeToTarget(handoff(target, "trash", 10, 8, {}, 2));
  await writeToTarget(handoff(target, "rock", 60, 8, {}));
  const doc = await readIndex(target);
  assert.deepEqual(doc.meta.sprites, {
    "rock-pose": { assetId: "rock", animationFamily: "pose" },
    "trash-can-lid-open": { assetId: "trash-can", animationFamily: "lid-open" },
  });
  // What Phaser's multiatlas and PixiJS read keeps its names.
  assert.deepEqual(doc.animations, {
    "trash-can-lid-open": ["trash-can-lid-open_000", "trash-can-lid-open_001"],
  });
  assert.deepEqual(doc.textures.flatMap((t: Doc) => t.frames.map((f: Doc) => f.filename)).sort(), [
    "rock-pose",
    "trash-can-lid-open_000",
    "trash-can-lid-open_001",
  ]);
});

test("minimum atlas time applies without a WebP preview", async () => {
  for (const preset of ["atlas-json", "aseprite-json", "atlas-pack"]) {
    const write = handoff(await dir(), "walk", 10, 16, {});
    write.profile.handoff = [{ preset }];
    write.output.fields = { frames: { width: 16, height: 8, count: 4, durationMs: 0.083 } };
    await assert.rejects(
      writeToTarget(write),
      (e) => failureOutcome(e).exitCode === 2 && String(e).includes("1 ms"),
    );
    assert.deepEqual(await readdir(write.targetDir), []);
  }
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

test("a page shared with a person's sprite marks the combined source type and every model", async () => {
  const target = await dir();
  const human = { ...provenance, digitalSourceType: DIGITAL_SOURCE_TYPES.human, models: [] };
  await writeToTarget(handoff(target, "walk", 10, 16, { maxSize: 64 }));
  await writeToTarget(handoff(target, "rock", 110, 16, { maxSize: 64 }, 1, human));
  const page = await readFile(join(target, "atlas/sprites-0.png"));
  assert.equal(readDigitalSourceType(page, "image/png"), DIGITAL_SOURCE_TYPES.composite);
  assert.equal(readMarkedModels(page, "image/png"), "scripted");
});

test("an oversized indexed page retains its pixel limit error", async () => {
  const target = await dir();
  const pick = () => writeToTarget(handoff(target, "walk", 10, 16, { maxSize: 64 }));
  await pick();
  const path = join(target, "atlas/sprites-0.png");
  const page = await readFile(path);
  page.writeUInt32BE(8192, 16);
  page.writeUInt32BE(8193, 20);
  await writeFile(path, page);
  await assert.rejects(pick(), /8192x8193.*67108864/u);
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

test("an index whose meta.sprites entry does not name its sprite is refused, not repacked", async () => {
  const target = await dir();
  await writeToTarget(handoff(target, "trash", 10, 8, {}, 2));
  const doc = await readIndex(target);
  doc.meta.sprites["trash-can-lid-open"] = { assetId: "trash", animationFamily: "can-lid" };
  await writeFile(join(target, "atlas/sprites.json"), JSON.stringify(doc));
  await assert.rejects(
    writeToTarget(handoff(target, "rock", 60, 8, {})),
    (e) => failureOutcome(e).exitCode === 2 && String(e).includes("meta.sprites"),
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

test("atlas pages can be delivered as KTX2 instead of PNG", async () => {
  const target = await dir();
  const options = { maxSize: 64, formats: ["ktx2"] };
  for (const [which, seed] of [
    ["walk", 10],
    ["idle", 60],
  ] as const)
    await writeToTarget(handoff(target, which, seed, 16, options));
  const doc = await readIndex(target);
  assert.deepEqual(Object.keys(doc.animations), ["fern-idle", "fern-walk"]);
  for (const [n, t] of doc.textures.entries()) {
    assert.ok(t.image.endsWith(".ktx2"));
    assert.equal(t.image, t.ktx2);
    assert.equal(t.repackSource, t.image.replace(/\.ktx2$/, ".png"));
    const bytes = await readFile(join(target, "atlas", t.image));
    const texture = await decodeKtx2(bytes);
    const aligned = (n: number) => Math.ceil(n / 4) * 4;
    assert.deepEqual([texture.width, texture.height], [aligned(t.size.w), aligned(t.size.h)]);
    const png = decodePng(await readFile(join(target, "atlas", `sprites-${n}.png`)));
    assert.ok(rmse(texture, blockAligned(png)) <= 4);
    assert.equal(readDigitalSourceType(bytes, "image/ktx2"), DIGITAL_SOURCE_TYPES.generated);
  }
});

test("a KTX2 page whose used area is not a multiple of 4 is padded and decodes within the error", async () => {
  const target = await dir();
  // One 13x8 still: the page uses 13x8, so its KTX2 is 16x8 with three transparent columns.
  await writeToTarget(handoff(target, "rock", 30, 13, { maxSize: 64, formats: ["png", "ktx2"] }));
  const [t] = (await readIndex(target)).textures;
  assert.deepEqual(
    [t.size, t.frames[0].frame],
    [
      { w: 13, h: 8 },
      { x: 0, y: 0, w: 13, h: 8 },
    ],
  );
  const texture = await decodeKtx2(await readFile(join(target, "atlas", t.ktx2)));
  assert.deepEqual([texture.width, texture.height], [16, 8]);
  for (let y = 0; y < 8; y++)
    for (let x = 13; x < 16; x++) assert.equal(getPixel(texture, x, y)[3], 0);
  const png = decodePng(await readFile(join(target, "atlas", t.image)));
  const art = createRaster(13, 8);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 13; x++) setPixel(art, x, y, getPixel(texture, x, y));
  assert.ok(rmse(art, png) <= 4);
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

/** A hand-off of `which` into `target` through the profile's `handoff` list. */
const handOffThrough = (target: string, which: keyof typeof SPECS, handoffList: unknown[]) => {
  const write = handoff(target, which, 10, 16, {});
  write.profile.handoff = handoffList as never;
  // A manifest a still renders: the synthetic one reads a strip's frames.
  write.profile.manifest = { assetId: "{{spec.assetId}}", path: "{{output.path}}" };
  return writeToTarget(write);
};

test("an entry that names its kinds runs only for them", async () => {
  const target = await dir();
  const names = async (which: keyof typeof SPECS, list: unknown[]) =>
    (await handOffThrough(target, which, list)).handoff.map((h) => h.preset);
  // atlas-json supports strip kinds; this atlas-pack entry names the still alone.
  const list = [{ preset: "atlas-json" }, { preset: "atlas-pack", kinds: ["still"] }];
  assert.deepEqual(await names("walk", list), ["atlas-json"]);
  assert.deepEqual(await names("rock", list), ["atlas-pack"]);
});

test("a kind no entry of the profile's handoff applies to is refused before anything is written", async () => {
  const target = await dir();
  const before = await readdir(target, { recursive: true });
  await assert.rejects(
    handOffThrough(target, "rock", [{ preset: "atlas-json" }]),
    (e) =>
      failureOutcome(e).exitCode === 2 &&
      failureOutcome(e).error?.code === "invalid_input" &&
      String(e).includes('"still"'),
  );
  assert.deepEqual(await readdir(target, { recursive: true }), before);
});

test("a hand-off warns of each entry it leaves out when only presets for every kind run", async () => {
  const target = await dir();
  const rock = await handOffThrough(target, "rock", [
    { preset: "manifest" },
    { preset: "atlas-json" },
  ]);
  assert.deepEqual(
    rock.handoff.map((h) => h.preset),
    ["manifest"],
  );
  assert.equal(rock.handoffWarnings?.length, 1);
  assert.match(rock.handoffWarnings[0] ?? "", /^atlas-json .*"still".*kinds/);
  // A preset that chose the kind ran: what it left out is the profile's choice, not a warning.
  const list = [{ preset: "manifest" }, { preset: "atlas-pack" }, { preset: "atlas-json" }];
  assert.equal((await handOffThrough(target, "rock", list)).handoffWarnings, undefined);
});
