/**
 * A pick of a strip staged from an editable source records `lineage` on the version it appends
 *: a `derived-from` edge to the source file, library-relative with its sha256. A source
 * outside the library root refuses the pick before anything is written.
 */
import "../fixtures/env.ts";
import { approve } from "../fixtures/env.ts";
import { reuseWorld } from "../fixtures/release-library.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cli, type CliCallResult as Result } from "../../src/testing/cli.ts";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { join } from "node:path";
import { parseReview } from "../../src/library/review.ts";
import { relationshipGraph } from "../../src/library/relations.ts";
import { scanLibrary } from "../../src/library/write.ts";
import type { AssetSpec, EditableSource } from "../../src/types.ts";
import { configureStill, passingScript, stageArgs } from "../fixtures/library-stage.ts";
import { gitTarget } from "../fixtures/git.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";

delete process.env["VERCEL_AI_GATEWAY_API_KEY"];

approve(passingScript);

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
const doc = (r: Result): Record<string, any> => JSON.parse(r.stdout);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

const spec: AssetSpec = { kind: "still", assetId: "lantern", subject: "fern" };

const stagedStill = reuseWorld(async () => {
  const world = await syntheticWorld();
  const targetDir = realpathSync(gitTarget(world.targetDir));
  configureStill(world.profile, "props/lights");
  const profile = join(world.dir, "profile.json");
  const stage = await cli(await stageArgs(world, spec));
  assert.equal(stage.code, 0, stage.stdout + stage.stderr);
  const runDir = doc(stage)["runDir"] as string;
  return { world, targetDir, profile, runDir };
});
async function staged(source: (targetDir: string) => string) {
  const { targetDir, profile, runDir } = await stagedStill();
  const path = source(targetDir);
  const editableSource: EditableSource = {
    path,
    sha256: sha("source one"),
    format: "aseprite",
    frames: [0, 1],
    durationsMs: [100, 100],
  };
  const runPath = join(runDir, "run.json");
  const run = JSON.parse(await readFile(runPath, "utf8"));
  run.candidates[0].provenance.editableSource = editableSource;
  await writeFile(runPath, JSON.stringify(run));
  const pick = () =>
    cli(["pick", "--run", runDir, "--candidate", "c1", "--target", targetDir, "--json"]);
  const restage = async (sha256: string) => {
    const again = JSON.parse(await readFile(runPath, "utf8"));
    again.candidates[0].provenance.editableSource = { ...editableSource, sha256 };
    await writeFile(runPath, JSON.stringify(again));
  };
  return { targetDir, profile, path, editableSource, pick, restage };
}

const status = (dir: string) =>
  execFileSync("git", ["status", "--porcelain", "-uall"], { cwd: dir, encoding: "utf8" });

test("a pick records a derived-from edge to the editable source, and a source edit lists it as changed", async () => {
  const s = await staged((dir) => {
    mkdirSync(join(dir, "props/lights/src"), { recursive: true });
    return join(dir, "props/lights/src/lantern.aseprite");
  });
  await writeFile(s.path, "source one");
  const picked = await s.pick();
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  const reviewPath = join(s.targetDir, "props/lights/lantern.review.json");
  const record = parseReview(await readFile(reviewPath, "utf8"), reviewPath);
  assert.deepEqual(record.versions.at(-1)!["lineage"], [
    { relation: "derived-from", file: "src/lantern.aseprite", sha256: sha("source one") },
  ]);
  const libraryRoot = join(s.targetDir, "props/lights");
  const graph = () =>
    relationshipGraph(libraryRoot, scanAssets(libraryRoot, [reviewPath], [record]));
  assert.deepEqual(graph().problems, []);
  assert.deepEqual(graph().edges[0]!.source, {
    file: "src/lantern.aseprite",
    sha256: sha("source one"),
  });
  assert.deepEqual(graph().changedSources, []);
  const relations = await cli([
    "library",
    "relations",
    "--target",
    s.targetDir,
    "--profile",
    s.profile,
    "--json",
  ]);
  assert.equal(relations.code, 0, relations.stdout + relations.stderr);
  assert.deepEqual(
    doc(relations)["edges"].map((e: { source: unknown }) => e.source),
    [{ file: "src/lantern.aseprite", sha256: sha("source one") }],
  );
  const check = await cli([
    "library",
    "check",
    "--target",
    s.targetDir,
    "--profile",
    s.profile,
    "--json",
  ]);
  assert.equal(check.code, 0, check.stdout + check.stderr);

  await writeFile(s.path, "source two");
  const changed = graph().changedSources;
  assert.equal(changed.length, 1);
  assert.equal(changed[0]!.currentSha256, sha("source two"));
  const human = await cli([
    "library",
    "relations",
    "--target",
    s.targetDir,
    "--profile",
    s.profile,
  ]);
  assert.match(
    human.stdout,
    new RegExp(
      `file:src/lantern\\.aseprite recorded ${sha("source one")}, current ${sha("source two")}`,
    ),
  );
  assert.equal(scanLibrary(libraryRoot).unreadable.length, 0);
});

test("a source edit that renders the same media records the new source hash on the current version", async () => {
  const s = await staged((dir) => {
    mkdirSync(join(dir, "props/lights/src"), { recursive: true });
    return join(dir, "props/lights/src/lantern.aseprite");
  });
  await writeFile(s.path, "source one");
  assert.equal((await s.pick()).code, 0);
  // An edit to another tag, or to frame timing: the source bytes change, the strip does not.
  await writeFile(s.path, "source two");
  await s.restage(sha("source two"));
  const again = await s.pick();
  assert.equal(again.code, 0, again.stdout + again.stderr);
  assert.equal(doc(again)["library"]?.["appended"] ?? false, false);
  const reviewPath = join(s.targetDir, "props/lights/lantern.review.json");
  const record = parseReview(await readFile(reviewPath, "utf8"), reviewPath);
  assert.equal(record.versions.length, 1);
  assert.deepEqual(record.versions[0]!["lineage"], [
    { relation: "derived-from", file: "src/lantern.aseprite", sha256: sha("source two") },
  ]);
  const relations = await cli([
    "library",
    "relations",
    "--target",
    s.targetDir,
    "--profile",
    s.profile,
    "--json",
  ]);
  assert.equal(relations.code, 0, relations.stdout + relations.stderr);
  assert.deepEqual(doc(relations)["changedSources"], []);
});

test("the target's provenance names the editable source by its library-relative path", async () => {
  const s = await staged((dir) => {
    mkdirSync(join(dir, "props/lights/src"), { recursive: true });
    return join(dir, "props/lights/src/lantern.aseprite");
  });
  await writeFile(s.path, "source one");
  assert.equal((await s.pick()).code, 0);
  const written = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], {
    cwd: s.targetDir,
    encoding: "utf8",
  })
    .split("\n")
    .filter((file) => file.endsWith(".provenance.json"));
  assert.ok(written.length > 0, "the pick wrote a provenance file");
  for (const file of written) {
    const text = await readFile(join(s.targetDir, file), "utf8");
    assert.equal(JSON.parse(text).editableSource.path, "src/lantern.aseprite");
    assert.ok(!text.includes(s.targetDir), `${file} holds no absolute path`);
  }
});

test("a source outside the library root refuses the pick with exit 2 and writes nothing", async () => {
  const s = await staged((dir) => join(dir, "art/lantern.aseprite"));
  mkdirSync(join(s.targetDir, "art"), { recursive: true });
  await writeFile(s.path, "source one");
  const before = status(s.targetDir);
  const picked = await s.pick();
  assert.equal(picked.code, 2, picked.stdout + picked.stderr);
  assert.match(picked.stdout + picked.stderr, /editable source/);
  assert.equal(status(s.targetDir), before);
});

function scanAssets(
  _libraryRoot: string,
  paths: string[],
  records: Array<ReturnType<typeof parseReview>>,
) {
  return paths.map((reviewPath, i) => ({ reviewPath, review: { record: records[i]! } }));
}
