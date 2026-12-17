import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { shapeAudioHandoff } from "../../src/audio/handoff.ts";
import { machineFields, newCard, writeCard } from "../../src/library/card.ts";
import { appendVersion, emptyReview, writeReview } from "../../src/library/review.ts";
import { sampleWav } from "../../src/testing/index.ts";
import type { AssetSpec } from "../../src/types.ts";
import { fixtureLibrary, GAME, libraryProfile, RUN_ID, sha256 } from "../fixtures/library.ts";

const cwd = fileURLToPath(new URL("../..", import.meta.url));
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

function check(
  dir: string,
): Promise<{ code: number; problems: { code: string; file: string; reference?: string }[] }> {
  return new Promise((resolve, reject) => {
    const args = ["src/cli.ts", "library", "check", "--target", dir, "--json"];
    const child = execFile(
      process.execPath,
      args,
      { cwd, timeout: 60_000 },
      (error, stdout, stderr) => {
        try {
          resolve({ code: error ? Number(error.code) : 0, problems: JSON.parse(stdout).problems });
        } catch {
          reject(new Error(stdout + stderr));
        }
      },
    );
    child.stdin?.end();
  });
}

test("library check refuses a layer set whose members differ in length", async () => {
  const lib = fixtureLibrary();
  const rootSha = music(lib.root, "town", 4410);
  music(lib.root, "town-no-drums", 4410, "remove-stem", rootSha);
  const equal = await check(lib.dir);
  assert.deepEqual(
    equal.problems.filter((p) => p.code === "layer_set_length"),
    [],
  );

  music(lib.root, "town-no-drums", 4411, "remove-stem", rootSha);
  const longer = await check(lib.dir);
  assert.equal(longer.code, 6);
  const found = longer.problems.filter((p) => p.code === "layer_set_length");
  assert.equal(found.length, 1);
  assert.equal(found[0]!.file, "town-no-drums.md");
  assert.equal(found[0]!.reference, "town");
});

test("a picked stem edit's hand-off lists its layer set", async () => {
  const lib = fixtureLibrary();
  const rootSha = music(lib.root, "town", 4410);
  const spec = { kind: "music", assetId: "town-no-bass", subject: "town" } as unknown as AssetSpec;
  const shaped = await shapeAudioHandoff({
    profile: libraryProfile(),
    spec,
    targetDir: lib.dir,
    bytes: sampleWav({ frames: 4411 }),
    fields: { audio: { edit: { op: "remove-stem", parent: rootSha, stem: "bass" } } },
    sidecars: [],
  });
  assert.deepEqual(shaped.fields["layerSet"], {
    root: "town",
    members: [
      { assetId: "town", path: "assets/town.wav", frames: 4410 },
      { assetId: "town-no-bass", path: "assets/town-no-bass.wav", frames: 4411 },
    ],
  });
  assert.match(shaped.warnings.join("\n"), /town-no-bass has 4411 frames, town has 4410/);
});
