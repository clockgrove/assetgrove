import { approve, approveProfile, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { cli } from "../../src/testing/index.ts";
import { gitTarget } from "../fixtures/git.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

async function project() {
  const world = await syntheticWorld();
  const target = realpathSync(world.dir);
  const state = join(target, ".assetgrove");
  const runs = join(state, "runs");
  await mkdir(runs, { recursive: true });
  const profile = join(state, "profile.json");
  await writeFile(profile, JSON.stringify(world.profile));
  const status = async () => {
    const r = await cli(["status", "--target", target, "--json"]);
    assert.equal(r.code, 0, r.stdout);
    return JSON.parse(r.stdout);
  };
  return { world, profile, runs, status };
}

test("status lists stage previews until a pick into another folder names its destination", async () => {
  writeSettings({ delegation: { by: "dev:example", scopes: ["pick"] } });
  const { world, profile, runs, status } = await project();
  const target = gitTarget(realpathSync(world.targetDir));
  const script = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
  approve(script);
  approveProfile(world.profile, { targetDir: target });
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  const stage = await cli([
    "stage",
    "--spec",
    spec,
    "--bible",
    bible,
    "--profile",
    profile,
    "--runs",
    runs,
    "--candidates",
    "1",
    "--provider-script",
    script,
    "--json",
  ]);
  assert.equal(stage.code, 0, stage.stdout);
  const { runDir, runId, previews } = JSON.parse(stage.stdout);
  assert.ok(previews.length > 0);
  assert.deepEqual((await status()).openRuns[0].previews, previews);
  const pick = await cli([
    "pick",
    "--run",
    runDir,
    "--candidate",
    "c1",
    "--target",
    target,
    "--json",
  ]);
  assert.equal(pick.code, 0, pick.stdout);
  const after = await status();
  assert.deepEqual(after.openRuns, []);
  assert.deepEqual(after.pickedRuns, [{ runId, candidate: "c1", target }]);
});

test("status recommends changing the spec for QA exhaustion and resuming provider failures", async () => {
  const { runs, status } = await project();
  for (const exitCode of [4, 5]) {
    const dir = join(runs, String(exitCode));
    await mkdir(dir);
    await writeFile(join(dir, "request.json"), "{}");
    await writeFile(
      join(dir, "state.json"),
      JSON.stringify({ status: "failed", command: "stage", exitCode }),
    );
  }
  const { openRuns } = await status();
  assert.deepEqual(
    openRuns.map((r: { runId: string; next: string }) => [r.runId, r.next]),
    [
      ["4", "resume"],
      ["5", "change-spec"],
    ],
  );
});
