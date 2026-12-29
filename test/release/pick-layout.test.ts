import { approve, useAttended } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { pickCommand, pickGuard, pickRequest } from "../../src/commands/pick.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { pick, plannedMedia } from "../../src/handoff.ts";
import { readRun } from "../../src/loop.ts";
import { loadSettings } from "../../src/settings.ts";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { configureStill, passingScript, stageArgs } from "../fixtures/library-stage.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";

async function setup(t: TestContext, folder: string, manifest?: string) {
  const world = await syntheticWorld();
  t.after(() => rm(world.dir, { recursive: true, force: true }));
  const target = realpathSync(gitTarget(world.targetDir));
  configureStill(world.profile, "assets/" + folder, manifest);
  world.profile.layout.media = "assets/" + folder + "/{{spec.assetId}}.png";
  world.profile.layout.provenance = "assets/records/{{spec.assetId}}.json";
  world.profile.values = { style: "retro" };
  if (folder === "{{profile.style.edges}}") world.profile.style = { edges: "crisp" };
  const args = await stageArgs(world, { kind: "still", assetId: "fern", subject: "fern" });
  return { world, target, args };
}

async function staged(t: TestContext, folder: string) {
  const { target, args } = await setup(t, folder);
  approve(passingScript);
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const run = JSON.parse(result.stdout).runDir as string;
  return { run, target, candidate: "c1" };
}

for (const [name, folder, rendered] of [
  ["profile-value", "{{profile.style}}", "retro"],
  ["source-kind", "{{sourceKind}}", "generated"],
  ["literal-folder", "retro", "retro"],
] as const) {
  test(name + " pick confirms and replaces the file without a card once", async (t) => {
    const args = await staged(t, folder);
    const media = "assets/" + rendered + "/fern.png";
    const path = join(args.target, media);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "original");
    const shown: unknown[] = [];
    useAttended();
    const result = await runCommand(pickCommand, args, {
      settings: loadSettings(),
      log: () => {},
      prompt: {
        method: "tty",
        confirm: async (request) => {
          shown.push(request.details["uncommittedMedia"]);
          return true;
        },
      },
    });
    assert.deepEqual(shown, [media], result.error?.message);
    assert.equal(result.exitCode, 0, result.error?.message);
    assert.notEqual(await readFile(path, "utf8"), "original");
  });
}

test("style-collision refuses stage before calling the provider", async (t) => {
  const { world, args } = await setup(t, "{{profile.style.edges}}", "assets/crisp/fern.png");
  const script = join(world.dir, "record.mjs");
  await writeFile(
    script,
    `import {writeFileSync} from "node:fs";
  const call=()=>{writeFileSync(new URL("./called",import.meta.url),"yes");throw Error()};
  export default {paid:true,image:call,vision:call,decide:call};`,
  );
  approve(script);
  args[args.indexOf(passingScript)] = script;
  const result = await cli(args);
  assert.equal(result.code, 2, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).error.code, "invalid_input");
  assert.equal(existsSync(join(world.dir, "called")), false);
});

test("outside-edit after confirmation survives the locked pick", async (t) => {
  const args = await staged(t, "retro");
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

test("write-only output hash leaves the planned destination unknown", async (t) => {
  const args = await staged(t, "{{output.sha256}}");
  const run = await readRun(args.run);
  assert.equal(plannedMedia(run.profile, run, run.candidates[0]!, args.target), undefined);
  const result = await pick({
    runDir: args.run,
    targetDir: args.target,
    candidateId: args.candidate,
  });
  assert.match(result.mediaPath, /[\\/]assets[\\/][a-f0-9]{64}[\\/]fern\.png$/);
});
