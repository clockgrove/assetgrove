import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import {
  commitTargetWrite,
  prepareTargetWrites,
  writeToTarget,
  type TargetWrite,
} from "../../src/handoff.ts";
import { styleRecipeSchema } from "../../src/handoff/style-recipe.ts";
import { encodePng } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { validateProfile } from "../../src/profile.ts";
import { gitTarget } from "../fixtures/git.ts";
import { drawSubject, shelterSpec, syntheticProfile } from "../fixtures/synthetic.ts";

const picture = encodePng(drawSubject(48));
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const style = "Muted greens, dry brush on paper";
const recipePath = "style-recipes/woods.json";
async function target() {
  const dir = gitTarget(realpathSync(await mkdtemp(join(tmpdir(), "recipe-"))));
  await mkdir(join(dir, ".assetgrove/art-direction"), { recursive: true });
  await writeFile(join(dir, ".assetgrove/art-direction/moss.png"), picture);
  return dir;
}
function member(
  targetDir: string,
  assetId: string,
  references = [{ path: "moss.png", sha256: hash(picture) }],
): TargetWrite {
  const profile = syntheticProfile({ styleRecipe: { name: "woods", style } });
  delete profile.validator;
  const startedAt = "2026-01-01T00:00:00.000Z";
  const common = {
    route: "still",
    prompt: "private prompt /home/artist",
    startedAt,
    finishedAt: startedAt,
    costUsd: 0,
    referenceHashes: references.map((r) => r.sha256),
    parameters: {
      references,
      size: "512x512",
      providerOptions: { vendor: { apiKey: "synthetic-key" } },
    },
  };
  return {
    profile: validateProfile({ ...profile }, "fixture"),
    targetDir,
    spec: { ...shelterSpec, assetId },
    bibleVersion: "one",
    run: { runId: "r1", candidateId: "c1", pickedAt: startedAt },
    output: {
      bytes: encodePng(drawSubject(32, assetId.length)),
      mediaType: "image/png",
      extension: "png",
      fields: {
        frames: { width: 32, height: 32, count: 1 },
        anchor: { x: 16, y: 30 },
        bounds: { x: 3, y: 12, width: 26, height: 15 },
      },
    },
    provenance: {
      ...common,
      digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
      generator: "sprite-strip",
      models: ["vendor/ink"],
      requestIds: ["req"],
      bibleVersion: "one",
      license: "MIT",
      providerTerms: [],
      calls: [
        {
          ...common,
          operation: "still",
          outputGrant: { license: "MIT", plan: "fixture", commercial: true, relabel: true },
          model: "vendor/ink",
          seed: 17,
          costSource: "estimate",
          requestId: "req",
          requestIdSource: "local",
        },
      ],
    },
  };
}

test("one set snapshot validates and supplies a standalone image request", async () => {
  const dir = await target();
  const writes = await prepareTargetWrites([
    member(dir, "fern"),
    member(dir, "oak", [
      { path: join(dir, ".assetgrove/art-direction/moss.png"), sha256: hash(picture) },
    ]),
  ]);
  const files = [];
  for (const write of writes) files.push(...(await commitTargetWrite(write)).files);
  assert.deepEqual(
    files.filter((f) => f === recipePath),
    [recipePath],
  );
  const schema = JSON.parse(
    await readFile(new URL("../../docs/style-recipe.schema.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(schema, styleRecipeSchema);
  const recipe = JSON.parse(await readFile(join(dir, recipePath), "utf8"));
  const validate = new Ajv2020().compile(schema);
  assert.equal(validate(recipe), true, JSON.stringify(validate.errors));
  assert.equal(recipe.format, "assetgrove-style-recipe/1");
  assert.equal(recipe.name, "woods");
  assert.equal(recipe.files.length, 2);
  for (const [i, id] of ["fern", "oak"].entries()) {
    const { name, path, state, calls } = recipe.files[i];
    assert.deepEqual(
      { name, path, state },
      { name: id + "-shelter", path: `assets/source/${id}/shelter.png`, state: "pending" },
    );
    const [{ route, model, settings, references }] = calls;
    const images = [];
    for (const ref of references) {
      assert.equal(ref.path, ".assetgrove/art-direction/moss.png");
      const bytes = await readFile(join(dir, ref.path));
      assert.equal(hash(bytes), ref.sha256);
      images.push(bytes);
    }
    const request = {
      route,
      model,
      prompt: recipe.style + ". A new pine tree",
      images,
      ...settings,
    };
    assert.deepEqual(request, {
      route: "still",
      model: "vendor/ink",
      prompt: style + ". A new pine tree",
      images: [Buffer.from(picture)],
      size: "512x512",
      seed: 17,
    });
  }
});

test("a recipe excludes restricted cards and pictures, unverified paths and opaque provider data", async () => {
  const dir = await target();
  await writeToTarget(member(dir, "hidden"));
  const card = join(dir, "assets/source/hidden/hidden-shelter.md");
  await writeFile(
    card,
    (await readFile(card, "utf8")).replace(/^---\r?\n/, "---\nstorage: { level: private }\n"),
  );
  const path = "assets/source/hidden/shelter.png";
  const sha256 = hash(await readFile(join(dir, path)));
  const writes = await prepareTargetWrites([
    member(dir, "hidden"),
    member(dir, "oak", [
      { path, sha256 },
      { path: "../outside.png", sha256: hash(picture) },
      { path: "moss.png", sha256: "0".repeat(64) },
    ]),
  ]);
  for (const write of writes) await commitTargetWrite(write);
  const recipe = JSON.parse(await readFile(join(dir, recipePath), "utf8"));
  assert.deepEqual(recipe.files, [
    {
      name: "oak-shelter",
      path: "assets/source/oak/shelter.png",
      state: "pending",
      calls: [
        {
          route: "still",
          model: "vendor/ink",
          settings: { size: "512x512", seed: 17 },
          references: [],
        },
      ],
    },
  ]);
});

test("credential-bearing style text leaves no public snapshot", async () => {
  const dir = await target();
  const write = member(dir, "fern");
  write.profile.styleRecipe!.style = "Bearer synthetic-token";
  await assert.rejects(writeToTarget(write), { name: "InputError" });
  await assert.rejects(readFile(join(dir, recipePath)), { code: "ENOENT" });
});
