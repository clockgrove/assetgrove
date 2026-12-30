import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { disclose } from "../../src/disclosure.ts";
import { imageGenerators } from "../../src/generators/image.ts";
import { decodePng, encodePng } from "../../src/image/raster.ts";
import { loadAsset, locateAsset } from "../../src/library/actions.ts";
import { adoptHandEdit, originalFile, workingFile } from "../../src/library/adopt.ts";
import { creditsAsset } from "../../src/library/credits.ts";
import { stage } from "../../src/loop.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { loadSettings } from "../../src/settings.ts";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { GAME } from "../fixtures/library.ts";
import { scriptedProvider, shelterSpec, syntheticWorld } from "../fixtures/synthetic.ts";

const token = "{{provenance}}";
const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));

async function library() {
  const world = await syntheticWorld();
  const { targetDir, profile } = world;
  gitTarget(targetDir);
  delete profile.validator;
  profile.library = { root: "assets", game: GAME };
  profile.review.write = false;
  const pick = async (animationFamily: string, manifest: unknown) => {
    profile.manifest = manifest;
    const { runDir, run } = await stage({
      ...world,
      runsDir: join(targetDir, ".assetgrove/runs"),
      specDir: world.dir,
      routes: defaultRoutes,
      providerName: "scripted",
      generators: imageGenerators,
      candidates: 1,
      spec: { ...shelterSpec, animationFamily },
      provider: scriptedProvider(),
    });
    const picked = await cli(["pick", "--run", runDir, "--candidate", "c1", "--target", targetDir]);
    assert.equal(picked.code, 0, picked.stdout + picked.stderr);
    return run.candidates[0]!.provenance;
  };
  return { targetDir, profile, pick };
}

test("deep records supply credits, rebuild and adoption", async () => {
  const { targetDir, profile, pick } = await library();
  const record = await pick("shelter", {
    made: { route: "{{provenance.route}}", models: "{{provenance.models}}" },
    history: { a: { b: { c: { d: token } } } },
  });
  const card = join(targetDir, "assets/source/fern/fern-shelter.md");
  const asset = await loadAsset(locateAsset(card));
  const path = join(targetDir, "assets/manifests/fern/shelter.json");
  const manifest = await json(path);
  manifest.history.a.b.c.d.bibleVersion = "v99";
  manifest.history.a.b.c.d.calls[0].outputGrant = {
    license: "MIT",
    plan: "test",
    commercial: true,
    relabel: true,
    attribution: "Example Artist",
  };
  await writeFile(path, JSON.stringify(manifest));
  const credit = creditsAsset(asset.config.root, asset.dir, asset.assetId, asset.card.data);
  assert.deepEqual(credit.models, [...record.models].sort());
  assert.ok(credit.attribution.includes("Example Artist"));
  assert.deepEqual((await disclose(targetDir)).providers, [{ name: "scripted", assets: 1 }]);
  const config = join(targetDir, "profile.json");
  await writeFile(config, JSON.stringify(profile));
  const rebuilt = await cli(["library", "rebuild", "--target", targetDir, "--profile", config]);
  assert.equal(rebuilt.code, 0, rebuilt.stdout + rebuilt.stderr);
  const updated = await loadAsset(locateAsset(card));
  assert.equal(updated.card.data.bible, "v99");
  const original = join(targetDir, "original.png");
  await copyFile(asset.mediaPath, original);
  const image = decodePng(await readFile(original));
  image.data[0] = 200;
  image.data[3] = 255;
  await writeFile(asset.mediaPath, encodePng(image));
  await adoptHandEdit({
    asset: updated,
    targetDir,
    edited: await workingFile(updated),
    original: await originalFile(updated, original),
    gate: { settings: loadSettings() },
  });
  const adopted = (await json(path)).history.a.b.c.d;
  assert.equal(adopted.bibleVersion, "v99");
  assert.ok(adopted.steps.some((step: { op: string }) => step.op === "human-edit"));
});
