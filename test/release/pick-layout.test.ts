import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { pickGuard, pickRequest } from "../../src/commands/pick.ts";
import { pick } from "../../src/handoff.ts";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { configureStill, passingScript, stageArgs } from "../fixtures/library-stage.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";

async function setup(t: TestContext) {
  const world = await syntheticWorld();
  t.after(() => rm(world.dir, { recursive: true, force: true }));
  const target = realpathSync(gitTarget(world.targetDir));
  configureStill(world.profile, "assets/retro");
  world.profile.layout.media = "assets/retro/{{spec.assetId}}.png";
  world.profile.layout.provenance = "assets/records/{{spec.assetId}}.json";
  const args = await stageArgs(world, { kind: "still", assetId: "fern", subject: "fern" });
  return { target, args };
}

async function staged(t: TestContext) {
  const { target, args } = await setup(t);
  approve(passingScript);
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const run = JSON.parse(result.stdout).runDir as string;
  return { run, target, candidate: "c1" };
}

test("outside-edit after confirmation survives the locked pick", async (t) => {
  const args = await staged(t);
  const path = join(args.target, "assets/retro/fern.png");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "original");
  const request = await pickRequest(args);
  await writeFile(path, "edited");
  await assert.rejects(
    pick({
      runDir: args.run,
      targetDir: args.target,
      candidateId: args.candidate,
      underLock: pickGuard(request),
    }),
    { code: "version_changed" },
  );
  assert.equal(await readFile(path, "utf8"), "edited");
});
