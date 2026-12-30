import { approve, useAttended } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { copyFile, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { libraryAdoptCommand } from "../../src/commands/library.ts";
import { pickCommand } from "../../src/commands/pick.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { decodeImage, encodePng } from "../../src/image/raster.ts";
import { loadAsset, locateAsset } from "../../src/library/actions.ts";
import { loadSettings } from "../../src/settings.ts";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { configureStill, passingScript, stageArgs } from "../fixtures/library-stage.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";

for (const [folder, changeCard] of [
  ["assets", false],
  ["assets/{{profile.license}}", false],
  ["assets", true],
] as const) {
  const scenario = changeCard ? "despite a conflicting card license" : `under ${folder}`;
  test(`library adopt keeps the picked license ${scenario}`, async (t) => {
    const world = await syntheticWorld();
    t.after(() => rm(world.dir, { recursive: true, force: true }));
    const target = realpathSync(gitTarget(world.targetDir));
    configureStill(world.profile, folder, "manifests/{{spec.assetId}}.json", {
      license: "{{profile.license}}",
    });
    assert.equal(world.profile.license, "MIT");
    approve(passingScript);
    const staged = await cli(
      await stageArgs(
        world,
        { kind: "still", assetId: "fern", subject: "fern" },
        join(target, ".assetgrove/runs"),
      ),
    );
    assert.equal(staged.code, 0, staged.stdout + staged.stderr);

    const profile = join(world.dir, "profile.json");
    await writeFile(profile, JSON.stringify({ ...world.profile, license: "ISC" }));
    useAttended();
    const context = {
      settings: loadSettings(),
      log: () => {},
      prompt: { method: "tty" as const, confirm: async () => true },
    };
    const picked = await runCommand(
      pickCommand,
      { target, profile, run: JSON.parse(staged.stdout).runDir, candidate: "c1" },
      context,
    );
    assert.equal(picked.exitCode, 0, picked.error?.message);
    const dir = join(target, folder.replace("{{profile.license}}", "ISC"));
    const address = join(dir, "fern.md");
    if (changeCard) {
      const card = await readFile(address, "utf8");
      await writeFile(address, card.replace(/^license:.*$/m, "license: CC0-1.0"));
      assert.equal((await loadAsset(locateAsset(address))).card.data["license"], "CC0-1.0");
    }
    const media = join(dir, "fern.png");
    const original = join(world.dir, "original.png");
    await copyFile(media, original);
    const image = decodeImage(await readFile(original));
    image.data[0] = 255 - image.data[0]!;
    await writeFile(media, encodePng(image));

    const adopted = await runCommand(libraryAdoptCommand, { address, target, original }, context);
    assert.equal(adopted.exitCode, 0, adopted.error?.message);
    const asset = await loadAsset(locateAsset(address));
    assert.equal(asset.mediaPath, media);
    assert.equal(asset.record.versions.length, 2);
    assert.equal(asset.card.data["license"], "ISC");
    for (const path of [`${media}.provenance.json`, join(target, "manifests/fern.json")]) {
      assert.equal(JSON.parse(await readFile(path, "utf8")).license, "ISC");
    }
  });
}
