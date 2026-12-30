import "../fixtures/env.ts";
import { InputError } from "../../src/errors.ts";
import { cli } from "../../src/testing/cli.ts";
import { approve, approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkWrites } from "../../src/paths.ts";
import type { TargetProfile } from "../../src/types.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";
import type { World } from "../fixtures/synthetic.ts";
import { gitTarget } from "../fixtures/git.ts";
const passingScript = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
approve(passingScript);

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
function doc(result: Result): Record<string, any> {
  return JSON.parse(result.stdout);
}

/** Every file and directory under `dir`, relative to it. */
async function tree(dir: string): Promise<string[]> {
  return (await readdir(dir, { recursive: true }))
    .map((entry) => entry.toString().replaceAll("\\", "/"))
    .filter((entry) => entry !== ".git" && !entry.startsWith(".git/"));
}

/** Writes the world's inputs and stages one candidate through the CLI. */
async function stage(world: World, spec = shelterSpec): Promise<Result> {
  const specPath = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(specPath, JSON.stringify(spec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  return cli([
    "stage",
    ...["--spec", specPath, "--bible", bible, "--profile", profile],
    ...["--runs", world.runsDir, "--candidates", "1"],
    ...["--provider-script", passingScript, "--json"],
  ]);
}

/** A world whose profile `change` edits (its validator approved), with one candidate staged. */
async function stagedWorld(change: (profile: TargetProfile) => void = () => {}) {
  const world = await syntheticWorld();
  gitTarget(world.targetDir);
  change(world.profile);
  approveProfile(world.profile, { targetDir: world.targetDir });
  const staged = await stage(world);
  assert.equal(staged.code, 0, staged.stderr);
  return { world, runDir: doc(staged)["runDir"] as string };
}

function pick(runDir: string, targetDir: string): Promise<Result> {
  return cli(["pick", "--run", runDir, "--candidate", "c1", "--target", targetDir, "--json"]);
}

/** A directory link that needs no privilege on Windows (a junction) and is a symlink elsewhere. */
function linkDir(target: string, path: string): Promise<void> {
  return symlink(target, path, "junction");
}

test("a pick through a link in the target to another directory exits 2 with nothing written there", async () => {
  const { world, runDir } = await stagedWorld();
  const outside = join(world.dir, "outside");
  await mkdir(outside);
  await linkDir(outside, join(world.targetDir, "assets"));
  const r = await pick(runDir, world.targetDir);
  assert.equal(r.code, 2, r.stderr);
  assert.equal(doc(r)["error"].code, "invalid_input");
  assert.deepEqual(await tree(outside), []);
});

/** Sets the layout of the profile a staged run carries into its pick. */
async function relayout(runDir: string, layout: Partial<TargetProfile["layout"]>): Promise<void> {
  const path = join(runDir, "run.json");
  const record = JSON.parse(await readFile(path, "utf8"));
  record.profile.layout = { ...record.profile.layout, ...layout };
  await writeFile(path, JSON.stringify(record, null, 2));
}

test("a hand-off never writes over the file the approved validator runs, nor into .git", async () => {
  const check = "process.exit(0);\n";
  const { world, runDir } = await stagedWorld((profile) => {
    profile.validator = { command: [process.execPath, "check.mjs", "{{manifest}}"] };
  });
  await writeFile(join(world.targetDir, "check.mjs"), check);
  approveProfile(world.profile, { targetDir: world.targetDir });
  for (const manifest of ["check.mjs", ".git/hooks/post-checkout"]) {
    await relayout(runDir, { manifest });
    const r = await pick(runDir, world.targetDir);
    assert.equal(r.code, 2, `${manifest}: ${r.stderr}`);
    assert.equal(doc(r)["error"].code, "invalid_input");
    assert.deepEqual(await tree(world.targetDir), [".gitattributes", "check.mjs"]);
    assert.equal(await readFile(join(world.targetDir, "check.mjs"), "utf8"), check);
  }
  // stage refuses a .git layout before it spends.
  world.profile.layout = { ...world.profile.layout, manifest: ".git/hooks/post-checkout" };
  const staged = await stage(world);
  assert.equal(staged.code, 2, staged.stderr);
});

test("two writes cannot alias the same file", () => {
  assert.throws(() => checkWrites(["a/fern.png", "a/./fern.png"]), InputError);
});
