import "../fixtures/env.ts";
import { stage } from "../../src/loop.ts";
import { pick } from "../../src/handoff.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { audioGenerators } from "../../src/audio/kinds.ts";
import tone from "../fixtures/audio-script.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";
import { gitTarget } from "../fixtures/git.ts";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { decodeAudio, frameCount } from "../../src/audio/engine.ts";
import { layerSetHandoff, shapeAudioHandoff } from "../../src/audio/handoff.ts";
import { InputError } from "../../src/errors.ts";
import type { LayerCard } from "../../src/audio/layer-set.ts";
import { layerSetOf, layerSets, stemEditOf } from "../../src/audio/layer-set.ts";
import { machineFields, newCard, writeCard } from "../../src/library/card.ts";
import { appendVersion, emptyReview, writeReview } from "../../src/library/review.ts";
import { cli as run } from "../../src/testing/cli.ts";
import { sampleWav } from "../../src/testing/index.ts";
import type { AssetSpec } from "../../src/types.ts";
import { LOUDNESS } from "../fixtures/audio-project.ts";
import { LIBRARY_ROOT, GAME, libraryProfile, RUN_ID, sha256 } from "../fixtures/library.ts";

const temporary: string[] = [];
after(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

function musicLibrary() {
  const dir = gitTarget(realpathSync(mkdtempSync(join(tmpdir(), "layer-set-"))));
  temporary.push(dir);
  mkdirSync(join(dir, ".assetgrove"));
  writeFileSync(join(dir, ".assetgrove", "profile.json"), JSON.stringify(libraryProfile()));
  return { dir, root: join(dir, LIBRARY_ROOT) };
}

const AT = "2026-11-11T10:00:00Z";

/** A picked music card and its WAV in the library root; `parent` makes it a stem edit of that hash. */
function music(
  root: string,
  id: string,
  frames: number,
  op?: string,
  parent?: string,
  kind = "music",
): string {
  const bytes = sampleWav({ frames });
  const sha = sha256(bytes);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, `${id}.wav`), bytes);
  const provenance = {
    generator: "music",
    route: "scripted:test",
    models: ["test"],
    prompt: "a tune",
    parameters: {},
    requestIds: [],
    referenceHashes: [],
    bibleVersion: "3",
    license: "MIT",
    providerTerms: [],
    startedAt: AT,
    finishedAt: AT,
    costUsd: 0,
    calls: [],
  };
  writeFileSync(join(root, `${id}.wav.provenance.json`), `${JSON.stringify(provenance)}\n`);
  const review = appendVersion(emptyReview(`asset://${GAME}/${id}/review`), {
    sha256: sha,
    at: AT,
    run: RUN_ID,
    candidate: "c1",
    confirmation: { method: "headless", operator: "test:fixture" },
  });
  writeFileSync(join(root, `${id}.review.json`), writeReview(review));
  const fields = machineFields({
    resource: `${id}.wav`,
    provenance,
    provenanceResource: `${id}.wav.provenance.json`,
    review,
    reviewResource: `${id}.review.json`,
    kind,
    subject: "town",
    assetgrove: "0.2.0",
  });
  let text = writeCard(newCard({ title: id, tags: [] }, fields));
  if (op !== undefined)
    text = text.replace(
      "\n---\n",
      `\nedit: { parent: "${parent}", op: "${op}", stem: "drums" }\n---\n`,
    );
  writeFileSync(join(root, `${id}.md`), text);
  return sha;
}

const card = (id: string, sha256: string, op?: string, parent?: string): LayerCard => {
  const edit = op === undefined ? undefined : stemEditOf({ edit: { op, parent } });
  return { id, dir: "/library", sha256, ...(edit !== undefined && { edit }) };
};

test("a layer set is the root plus stem edits of a member's current version, transitively", () => {
  const cards = [
    card("town", "h0"),
    card("no-drums", "h1", "remove-stem", "h0"),
    card("congas", "h2", "swap-stem", "h1"),
    card("longer", "h3", "extend", "h0"),
    card("stale", "h4", "add-stem", "h-older"),
  ];
  const set = layerSets(cards).get("town");
  assert.deepEqual([...layerSets(cards).keys()], ["town"]);
  assert.deepEqual(
    set?.members.map((m) => m.id),
    ["congas", "no-drums"],
  );
  assert.equal(layerSetOf("congas", cards)?.root.id, "town");
  assert.equal(layerSetOf("longer", cards), undefined);
  assert.equal(layerSetOf("stale", cards), undefined);
});

test("stem edits whose WAVs match another member's join the set from the root, not each other", () => {
  const cards = [
    card("theme", "h0"),
    card("theme-remove-stem-bass", "h0", "remove-stem", "h0"),
    card("theme-swap-stem-drums", "h0", "swap-stem", "h0"),
  ];
  assert.deepEqual(
    layerSets(cards)
      .get("theme")
      ?.members.map((m) => m.id),
    ["theme-remove-stem-bass", "theme-swap-stem-drums"],
  );
});

test("a stem edit whose own parent was replaced roots the set of its current-version edits", () => {
  const cards = [
    card("a", "h-new"),
    card("b", "h1", "remove-stem", "h-old"),
    card("c", "h2", "swap-stem", "h1"),
  ];
  assert.deepEqual([...layerSets(cards).keys()], ["b"]);
  assert.deepEqual(
    layerSetOf("c", cards)?.members.map((m) => m.id),
    ["c"],
  );
});

test("library check refuses a layer set whose members differ in length, naming each length", async () => {
  const lib = musicLibrary();
  const rootSha = music(lib.root, "town", 4410);
  music(lib.root, "town-no-drums", 4410, "remove-stem", rootSha);
  const check = async () => {
    const result = await run(["library", "check", "--target", lib.dir, "--json"]);
    const problems = JSON.parse(result.stdout).problems as { code: string }[];
    return { code: result.code, found: problems.filter((p) => p.code === "layer_set_length") };
  };
  assert.deepEqual((await check()).found, []);

  music(lib.root, "town-no-drums", 4411, "remove-stem", rootSha);
  const { code, found } = await check();
  assert.notEqual(code, 0);
  assert.equal(found.length, 1);
  assert.equal((found[0] as { reference?: string }).reference, "town");
  assert.equal((found[0] as { file?: string }).file, "town.md");
  assert.deepEqual((found[0] as { members?: unknown }).members, [
    { assetId: "town", frames: 4410 },
    { assetId: "town-no-drums", frames: 4411 },
  ]);
});

test("library check refuses the rest of a chain whose first link was replaced", async () => {
  const lib = musicLibrary();
  const a = music(lib.root, "town", 4400);
  const b = music(lib.root, "town-no-drums", 4410, "remove-stem", a);
  music(lib.root, "town-no-drums-congas", 4411, "add-stem", b);
  music(lib.root, "town", 4399);
  const result = await run(["library", "check", "--target", lib.dir, "--json"]);
  const found = (
    JSON.parse(result.stdout).problems as { code: string; members?: unknown }[]
  ).filter((p) => p.code === "layer_set_length");
  assert.notEqual(result.code, 0);
  assert.deepEqual(
    found.map((p) => p.members),
    [
      [
        { assetId: "town-no-drums", frames: 4410 },
        { assetId: "town-no-drums-congas", frames: 4411 },
      ],
    ],
  );
});

test("a picked stem edit's hand-off names its layer set with each member's path and frames", async () => {
  const world = await syntheticWorld();
  temporary.push(world.dir);
  const target = gitTarget(world.targetDir);
  const profile = libraryProfile();
  profile.audio = { loudness: LOUDNESS };
  profile.manifest = { ...(profile.manifest as object), output: "{{output}}" };
  // Exercise real master processing and stem edits without a commercial route's 45 s minimum.
  const bounds = { minDurationS: 1, maxDurationS: 5 };
  const audio = {
    ...defaultRoutes["audio"],
    model: "test/stems",
    estimatedCostUsd: 0.1,
    audioModel: { kinds: ["music"] as const, ...bounds, inputAudio: bounds },
  };
  const stageTrack = async (assetId: string, edit?: Record<string, string>) => {
    const spec = {
      kind: "music",
      assetId,
      subject: "theme",
      brief: "a calm theme",
      form: "track",
      ...(edit ? { edit: { parent: "theme.wav", ...edit } } : { durationS: 1.5 }),
    } as AssetSpec;
    const { runDir } = await stage({
      spec,
      specDir: join(target, "assets"),
      bible: world.bible,
      bibleDir: world.bibleDir,
      profile,
      routes: { ...defaultRoutes, audio },
      provider: new ScriptedProvider(tone),
      providerName: "scripted",
      generators: audioGenerators,
      runsDir: world.runsDir,
      candidates: 1,
    });
    return runDir;
  };
  const runDir = await stageTrack("theme");
  const rootPick = { runDir, candidateId: "c1", targetDir: target };
  await pick(rootPick);
  const drums = await stageTrack("theme-swap-stem-drums", {
    op: "swap-stem",
    stem: "drums",
    with: "congas",
  });
  const bass = await stageTrack("theme-remove-stem-bass", { op: "remove-stem", stem: "bass" });
  // Sibling edits picked in one batch: the later one's hand-off names the earlier one too.
  const batch = join(world.dir, "batch.json");
  await writeFile(
    batch,
    JSON.stringify([bass, drums].map((run) => ({ run, candidate: "c1", target }))),
  );
  const result = await run(["pick", "--batch", batch, "--json"]);
  assert.equal(result.code, 0, result.stdout + result.stderr);

  const layerSetOfManifest = async (id: string) =>
    JSON.parse(await readFile(join(target, "manifests", `${id}.json`), "utf8")).output.layerSet;
  const framesOf = async (rel: string) =>
    frameCount(decodeAudio(new Uint8Array(await readFile(join(target, rel))), rel));
  const members = [
    { assetId: "theme", path: "assets/theme.wav" },
    { assetId: "theme-remove-stem-bass", path: "assets/theme-remove-stem-bass.wav" },
    { assetId: "theme-swap-stem-drums", path: "assets/theme-swap-stem-drums.wav" },
  ];
  const whole = {
    root: "theme",
    members: await Promise.all(
      members.map(async (m) => ({ ...m, frames: await framesOf(m.path) })),
    ),
    unmeasured: [],
  };
  assert.deepEqual(await layerSetOfManifest("theme-swap-stem-drums"), whole);

  // The root picked again, unchanged: its signed WAV is the hash its edits record.
  await pick(rootPick);
  assert.deepEqual(await layerSetOfManifest("theme"), whole);
});

for (const kind of ["sfx", "music"]) {
  test(`LFS advice for an unmeasured ${kind} member escapes its path`, async () => {
    const lib = musicLibrary();
    const root = join(lib.root, "[mix], v1");
    const id = kind === "music" ? "town" : "town-01";
    const parent = music(root, id, 4410, undefined, undefined, kind);
    writeFileSync(
      join(root, `${id}.wav`),
      `version https://git-lfs.github.com/spec/v1\noid sha256:${parent}\nsize 17664\n`,
    );
    const input = {
      profile: { ...libraryProfile(), audio: { loudness: LOUDNESS } },
      targetDir: lib.dir,
      bytes: sampleWav({ frames: 4411 }),
    };
    const result =
      kind === "music"
        ? await layerSetHandoff({
            ...input,
            spec: { kind, assetId: "town-no-bass", subject: "town" } as AssetSpec,
            fields: { audio: { edit: { op: "remove-stem", parent, stem: "bass" } } },
            mediaRel: "assets/town-no-bass.wav",
          })
        : await shapeAudioHandoff({
            ...input,
            spec: { kind, assetId: "town-02", subject: "town", variant: 2 } as unknown as AssetSpec,
            fields: {},
            sidecars: [],
          });
    assert.ok(
      result?.warnings.some((w) =>
        w.includes(`git lfs pull -I "assets/\\[mix\\]? v1/${id}.wav" -X ""`),
      ),
      JSON.stringify(result?.warnings),
    );
  });
}

test("a member whose WAV is a Git LFS pointer has null frames and is listed unmeasured", async () => {
  const lib = musicLibrary();
  const rootSha = music(lib.root, "town", 4410);
  writeFileSync(
    join(lib.root, "town.wav"),
    `version https://git-lfs.github.com/spec/v1\noid sha256:${rootSha}\nsize 17664\n`,
  );
  const spec = { kind: "music", assetId: "town-no-bass", subject: "town" } as unknown as AssetSpec;
  const shaped = await layerSetHandoff({
    profile: libraryProfile(),
    spec,
    targetDir: lib.dir,
    bytes: sampleWav({ frames: 4411 }),
    fields: { audio: { edit: { op: "remove-stem", parent: rootSha, stem: "bass" } } },
    mediaRel: "assets/town-no-bass.wav",
  });
  const layerSet = shaped?.layerSet as { members: { frames: number | null }[] };
  assert.deepEqual(
    layerSet.members.map((m) => m.frames),
    [null, 4411],
  );
  assert.deepEqual((layerSet as { unmeasured?: string[] }).unmeasured, ["town"]);
});

test("a member whose card's resource resolves outside the library root is refused, not read", async () => {
  const lib = musicLibrary();
  const rootSha = music(lib.root, "town", 4410);
  const outside = join(lib.dir, "outside");
  mkdirSync(outside, { recursive: true });
  renameSync(join(lib.root, "town.wav"), join(outside, "town.wav"));
  symlinkSync(join(outside, "town.wav"), join(lib.root, "town.wav"));
  const spec = { kind: "music", assetId: "town-no-bass", subject: "town" } as unknown as AssetSpec;
  await assert.rejects(
    layerSetHandoff({
      profile: libraryProfile(),
      spec,
      targetDir: lib.dir,
      bytes: sampleWav({ frames: 4410 }),
      fields: { audio: { edit: { op: "remove-stem", parent: rootSha, stem: "bass" } } },
      mediaRel: "assets/town-no-bass.wav",
    }),
    InputError,
  );
});
