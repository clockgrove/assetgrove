import "../fixtures/env.ts";

import { approve, approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { cli, type CliCallResult as Result } from "../../src/testing/cli.ts";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";

import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { failureOutcome } from "../../src/commands/result.ts";

import { pick } from "../../src/handoff.ts";

import { PRESETS } from "../../src/handoff/presets/index.ts";

import type { HandoffPreset, PresetRegistry } from "../../src/handoff/presets/index.ts";

import type { TargetProfile } from "../../src/types.ts";
import { git, gitTarget } from "../fixtures/git.ts";

import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";
const passingScript = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
approve(passingScript);

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
function doc(result: Result): Record<string, any> {
  return JSON.parse(result.stdout);
}

async function stagedPick(change: (profile: TargetProfile) => void) {
  const world = await syntheticWorld();
  gitTarget(world.targetDir);
  delete world.profile.validator;
  change(world.profile);
  approveProfile(world.profile, { targetDir: world.targetDir });
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  const base = ["--spec", spec, "--bible", bible, "--profile", profile, "--runs", world.runsDir];
  const staged = await cli([
    "stage",
    ...base,
    "--candidates",
    "1",
    "--provider-script",
    passingScript,
    "--json",
  ]);
  assert.equal(staged.code, 0, staged.stderr);
  const runDir = doc(staged)["runDir"] as string;
  return { world, runDir };
}

/** Core's presets and a loaded extension's preset whose check always finds a problem. */
const failingRegistry: PresetRegistry = {
  presets: new Map([
    ...PRESETS,
    [
      "ext:fail",
      {
        name: "ext:fail",
        optionsSchema: z.strictObject({}),
        write: async () => [{ path: "fail.txt", content: "x\n" }],
        check: async () => ["fail.txt reads back wrong"],
      } satisfies HandoffPreset,
    ],
  ]),
};

/** A hand-off list whose second preset's check fails (under `failingRegistry`). */
function failingCheck(profile: TargetProfile): void {
  profile.handoff = [{ preset: "manifest" }, { preset: "ext:fail" }];
}

test("a failed pick restores replaced files and removes new hand-off files", async () => {
  const { world, runDir } = await stagedPick((profile) => {
    failingCheck(profile);
    profile.layout.provenance = "record.json";
  });
  const targetDir = realpathSync(world.targetDir);
  const media = join(targetDir, "assets/source/fern/shelter.png");
  await mkdir(join(targetDir, "assets/source/fern"), { recursive: true });
  await writeFile(media, "old media");
  await writeFile(join(targetDir, "fail.txt"), "staged");
  git(targetDir, ["add", "fail.txt"]);
  await writeFile(join(targetDir, "fail.txt"), "working");
  const status = () => git(targetDir, ["status", "--porcelain", "--untracked-files=all"]);
  const before = status();
  await assert.rejects(
    pick({ runDir, candidateId: "c1", targetDir, registry: failingRegistry }),
    (error) => failureOutcome(error).error?.code === "handoff_check_failed",
  );
  assert.equal(status(), before);
  assert.equal(await readFile(media, "utf8"), "old media");
  assert.equal(await readFile(join(targetDir, "fail.txt"), "utf8"), "working");
  assert.equal(existsSync(join(targetDir, "assets/manifests/fern/shelter.json")), false);
  assert.equal(existsSync(join(targetDir, "record.json")), false);
});
