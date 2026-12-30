/**
 * Every hand-off writes the library beside the media, under the one library write lock (docs/library.md): the review record, the card, each index.md and the folder's log.md.
 * These run the real CLI and the real write-families into temporary Git repositories.
 */
import { approve, approveProfile, useAttended } from "../fixtures/env.ts";

import assert from "node:assert/strict";
import { cli, type CliCallResult as Result } from "../../src/testing/cli.ts";

import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";

import { join } from "node:path";
import { test } from "node:test";

import { parseReview } from "../../src/library/review.ts";
import type { ReviewRecord } from "../../src/library/review.ts";

import type { AssetSpec, TargetProfile } from "../../src/types.ts";

import { shelterSpec, syntheticWorld } from "../fixtures/synthetic.ts";
import type { World } from "../fixtures/synthetic.ts";
import { gitTarget } from "../fixtures/git.ts";

import { passingScript, stageArgs } from "../fixtures/library-stage.ts";
approve(passingScript);

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
function doc(result: Result): Record<string, any> {
  return JSON.parse(result.stdout);
}

const text = (path: string) => readFile(path, "utf8");

/** A world whose target is a Git repository. */
async function gitWorld(): Promise<World> {
  const world = await syntheticWorld();
  gitTarget(world.targetDir);
  return world;
}

/** Writes the world's inputs and stages one candidate through the CLI. */
async function stage(world: World, spec: AssetSpec = shelterSpec) {
  return cli(await stageArgs(world, spec));
}

/** A git world whose profile `change` edits (its validator approved), with one candidate staged. */
async function stagedWorld(change?: (profile: TargetProfile) => void) {
  const world = await gitWorld();
  change?.(world.profile);

  approveProfile(world.profile, { targetDir: world.targetDir });
  const staged = await stage(world);
  assert.equal(staged.code, 0, staged.stderr);
  return { world, runDir: doc(staged)["runDir"] as string };
}

function pick(runDir: string, targetDir: string): Promise<Result> {
  return cli(["pick", "--run", runDir, "--candidate", "c1", "--target", targetDir, "--json"]);
}

async function picked(runDir: string, targetDir: string) {
  const r = await pick(runDir, targetDir);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  return doc(r);
}

async function logLines(path: string): Promise<string[]> {
  return (await text(path)).split("\n").filter((line) => line.startsWith("- "));
}

async function review(path: string): Promise<ReviewRecord> {
  return parseReview(await text(path), path);
}

test("pick rejects another asset's rendered resource before confirmation", async () => {
  const { world, runDir } = await stagedWorld((p) => {
    p.layout.media = "assets/source/fern/{{spec.animationFamily}}.{{output.extension}}";
  });
  await picked(runDir, world.targetDir);
  const second = await stage(world, {
    ...shelterSpec,
    assetId: "another",
    subject: "fern",
    frames: { count: 4 },
  });
  assert.equal(second.code, 0, second.stderr);
  useAttended();
  const r = await pick(doc(second)["runDir"], world.targetDir);
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.equal(doc(r)["error"].code, "asset_conflict");
});

test("a pick interrupted after the media write is completed by repeating it: one version, card, indexes and log", async () => {
  const { world, runDir } = await stagedWorld();
  await picked(runDir, world.targetDir);
  const dir = join(world.targetDir, "assets/source/fern");
  // The state of a process that died with only the media, provenance and manifest written.
  for (const path of [
    join(dir, "fern-shelter.md"),
    join(dir, "fern-shelter.review.json"),
    join(dir, "log.md"),
    join(dir, "index.md"),
    join(world.targetDir, "assets/source/index.md"),
  ]) {
    await rm(path);
  }
  await picked(runDir, world.targetDir);
  for (const file of ["fern-shelter.md", "index.md", "log.md"])
    assert.ok(existsSync(join(dir, file)));
  assert.equal((await logLines(join(dir, "log.md"))).length, 1);
  const record = await review(join(dir, "fern-shelter.review.json"));
  assert.equal(record.versions.length, 1);
  assert.equal(record.annotations.filter((a) => a["ag:action"] === "pick").length, 1);
});
