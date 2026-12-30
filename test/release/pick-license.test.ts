import { approve, useAttended } from "../fixtures/env.ts";
import { reuseWorld } from "../fixtures/release-library.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { pickCommand } from "../../src/commands/pick.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { loadSettings } from "../../src/settings.ts";
import { cli } from "../../src/testing/cli.ts";
import { gitTarget } from "../fixtures/git.ts";
import { configureStill, passingScript, stageArgs } from "../fixtures/library-stage.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";

async function stage(separateRecord: boolean) {
  const world = await syntheticWorld();
  configureStill(world.profile, "assets/{{profile.license}}");
  if (separateRecord) world.profile.layout.provenance = "records/{{spec.assetId}}.json";
  const args = await stageArgs(world, { kind: "still", assetId: "fern", subject: "fern" });
  approve(passingScript);
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  return { world, run: JSON.parse(result.stdout).runDir as string };
}

const separate = reuseWorld(() => stage(true));

async function staged(t: TestContext, separateRecord = true) {
  const { world, run } = separateRecord ? await separate() : await stage(false);
  if (!separateRecord) t.after(() => rm(world.dir, { recursive: true, force: true }));
  // Confirmation records live outside the restored run. Give each pick its own target.
  const target = realpathSync(gitTarget(await mkdtemp(join(world.dir, "target-"))));
  const profile = join(world.dir, "profile.json");
  const change = () => writeFile(profile, JSON.stringify({ ...world.profile, license: "ISC" }));
  const path = join(target, "assets/ISC/fern.png");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "original");
  const shown: unknown[] = [];
  useAttended();
  const pick = (onConfirm?: () => Promise<void>) =>
    runCommand(
      pickCommand,
      { run, candidate: "c1", target, profile },
      {
        settings: loadSettings(),
        log: () => {},
        prompt: {
          method: "tty",
          confirm: async (request) => {
            shown.push([request.details["uncommittedMedia"], request.details["licenses"]]);
            await onConfirm?.();
            return true;
          },
        },
      },
    );
  return {
    change,
    pick,
    path,
    shown,
    original: join(target, "assets/MIT/fern.png"),
    record: join(target, "records/fern.json"),
  };
}

const current = ["assets/ISC/fern.png", [{ candidate: "c1", license: "ISC" }]];

test("post-stage license edit confirms and replaces the current destination", async (t) => {
  const { change, pick, path, shown, record } = await staged(t);
  await change();
  const result = await pick();
  assert.equal(result.exitCode, 0, result.error?.message);
  assert.deepEqual(shown, [current]);
  assert.notEqual(await readFile(path, "utf8"), "original");
  assert.equal(JSON.parse(await readFile(record, "utf8")).license, "ISC");
});

test("reconfirm once after a license edit during confirmation", async (t) => {
  const { change, pick, path, shown, original } = await staged(t);
  const stale = await pick(change);
  assert.equal(stale.error?.code, "plan_changed");
  assert.equal(await readFile(path, "utf8"), "original");
  assert.equal(existsSync(original), false);
  const fresh = await pick();
  assert.equal(fresh.exitCode, 0, fresh.error?.message);
  assert.deepEqual(shown, [[undefined, undefined], current]);
});

test("default provenance follows the confirmed license folder", async (t) => {
  const { change, pick, path, shown } = await staged(t, false);
  await change();
  const result = await pick();
  assert.deepEqual(shown, [current]);
  assert.equal(result.exitCode, 0, result.error?.message);
  assert.equal(JSON.parse(await readFile(`${path}.provenance.json`, "utf8")).license, "ISC");
});
