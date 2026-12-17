import "../fixtures/env.ts";
import { approve, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { decodeAudio, frameCount } from "../../src/audio/engine.ts";
import { shapeAudioHandoff } from "../../src/audio/handoff.ts";
import type { LayerCard } from "../../src/audio/layer-set.ts";
import { layerSetOf, layerSets, stemEditOf } from "../../src/audio/layer-set.ts";
import { machineFields, newCard, writeCard } from "../../src/library/card.ts";
import { appendVersion, emptyReview, writeReview } from "../../src/library/review.ts";
import { cli as run } from "../../src/testing/cli.ts";
import { sampleWav } from "../../src/testing/index.ts";
import type { AssetSpec } from "../../src/types.ts";
import { audioProject, cleanAudioProjects, cli, confirm, doc } from "../fixtures/audio-project.ts";
import { fixtureLibrary, GAME, libraryProfile, RUN_ID, sha256 } from "../fixtures/library.ts";

after(cleanAudioProjects);

const AT = "2026-11-11T10:00:00Z";

/** A picked music card and its WAV in the library root; `parent` makes it a stem edit of that hash. */
function music(root: string, id: string, frames: number, op?: string, parent?: string): string {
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
    kind: "music",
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

test("library check refuses a layer set whose members differ in length, naming each length", async () => {
  const lib = fixtureLibrary();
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

test("a picked stem edit's hand-off names its layer set with each member's path and frames", async () => {
  writeSettings({ roles: { audio: { provider: "scripted", model: "google/lyria-4" } } });
  useAttended();
  const p = await audioProject();
  const profile = JSON.parse(await readFile(p.profilePath, "utf8"));
  profile.manifest = { ...profile.manifest, output: "{{output}}" };
  await writeFile(p.profilePath, JSON.stringify(profile));
  const script = join(p.dir, "script.ts");
  await writeFile(
    script,
    `import { toneWav } from "${new URL("../fixtures/wav.ts", import.meta.url).pathname}";
export default {
  paid: true,
  image() { throw new Error("no image call"); },
  vision() { throw new Error("no vision call"); },
  audio(request) {
    const length = Math.round((request.durationS + 0.3) * 44100);
    return { audio: { mediaType: "audio/wav", bytes: toneWav({ channels: 2, length }) }, costUsd: 0.1 };
  },
};
`,
  );
  approve(script);
  const paid = async (args: string[], cwd?: string) => {
    const result = await cli(args, cwd);
    if (result.code !== 8) return result;
    await confirm(doc(result)["error"].confirmation.id as string);
    return cli(args, cwd);
  };
  const pick = async (runDir: string) => {
    const picked = await paid(
      ["pick", "--run", runDir, "--candidate", "c1", "--target", p.target, "--json"],
      p.target,
    );
    assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  };
  const common = ["--bible", p.bible, "--profile", p.profilePath, "--runs", p.runs];
  const provider = ["--provider-script", script, "--json"];

  const spec = await p.spec({
    kind: "music",
    assetId: "theme",
    brief: "a calm theme",
    form: "track",
    durationS: 45,
  });
  const staged = await paid(["stage", "--spec", spec, ...common, "--candidates", "1", ...provider]);
  await pick(doc(staged)["runDir"]);
  const track = join(p.target, "assets", "theme.wav");
  const swap = ["--swap-stem", "drums", "--with", "congas"];
  const edited = await paid(["edit-track", "--track", track, ...swap, ...common, ...provider]);
  await pick(doc(edited)["runDir"]);

  const manifest = JSON.parse(
    await readFile(join(p.target, "manifests", "theme-swap-stem-drums.json"), "utf8"),
  );
  const framesOf = async (rel: string) =>
    frameCount(decodeAudio(new Uint8Array(await readFile(join(p.target, rel))), rel));
  const members = [
    { assetId: "theme", path: "assets/theme.wav" },
    { assetId: "theme-swap-stem-drums", path: "assets/theme-swap-stem-drums.wav" },
  ];
  assert.deepEqual(manifest.output.layerSet, {
    root: "theme",
    members: await Promise.all(
      members.map(async (m) => ({ ...m, frames: await framesOf(m.path) })),
    ),
    unmeasured: [],
  });
});

test("a member whose WAV is a Git LFS pointer has null frames and is listed unmeasured", async () => {
  const lib = fixtureLibrary();
  const rootSha = music(lib.root, "town", 4410);
  writeFileSync(
    join(lib.root, "town.wav"),
    `version https://git-lfs.github.com/spec/v1\noid sha256:${rootSha}\nsize 17664\n`,
  );
  const spec = { kind: "music", assetId: "town-no-bass", subject: "town" } as unknown as AssetSpec;
  const shaped = await shapeAudioHandoff({
    profile: libraryProfile(),
    spec,
    targetDir: lib.dir,
    bytes: sampleWav({ frames: 4411 }),
    fields: { audio: { edit: { op: "remove-stem", parent: rootSha, stem: "bass" } } },
    sidecars: [],
  });
  const layerSet = shaped.fields["layerSet"] as { members: { frames: number | null }[] };
  assert.deepEqual(
    layerSet.members.map((m) => m.frames),
    [null, 4411],
  );
  assert.deepEqual((layerSet as { unmeasured?: string[] }).unmeasured, ["town"]);
});
