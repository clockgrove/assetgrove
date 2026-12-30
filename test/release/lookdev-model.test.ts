import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { StagedCandidate } from "../../src/loop.ts";
import { cli } from "../../src/testing/cli.ts";
import { lookdevModel } from "../fixtures/lookdev-model.ts";
import { quadrupedTemplate } from "../fixtures/quadruped.ts";

test("lod and rig preserve look-dev side files from staged and picked models", async () => {
  const { dir, spec, profile, source, runDir, candidate, runs } = await lookdevModel();
  const target = JSON.parse(await readFile(profile, "utf8"));
  const picked = join(source, "kit.glb");
  const record = join(dir, "provenance.json");
  await writeFile(record, JSON.stringify(candidate.provenance));
  const stagedArgs = [
    "--model",
    join(runDir, candidate.file),
    "--provenance",
    record,
    "--spec",
    spec,
  ];
  const pickedArgs = [
    "--model",
    picked,
    "--provenance",
    picked + ".provenance.json",
    "--spec",
    spec,
  ];
  function images(c: StagedCandidate) {
    return Object.fromEntries((c.sidecars ?? []).map((s) => [s.name, s.sha256]));
  }
  const expected = images(candidate);
  assert.ok(expected["kit.groom.summer.length.png"]);
  async function run(command: string, args: string[]) {
    const result = await cli([command, ...args, "--profile", profile, "--runs", runs, "--json"]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const c: StagedCandidate = JSON.parse(result.stdout).candidates[0];
    assert.deepEqual(images(c), expected);
    return c.sha256;
  }
  target.model3d.budgets.lods = 2;
  target.model3d.lods = [
    { level: 0, triangleRatio: 1, minScreenHeight: 0.15 },
    { level: 1, triangleRatio: 0.5, minScreenHeight: 0 },
  ];
  await writeFile(profile, JSON.stringify(target));
  const baseline = await run("lod", ["--run", runDir, "--candidate", candidate.id]);
  assert.equal(await run("lod", stagedArgs), baseline);
  assert.equal(await run("lod", pickedArgs), baseline);

  delete target.model3d.lods;
  await writeFile(join(dir, "rig.json"), JSON.stringify(quadrupedTemplate()));
  target.model3d.rig = { template: "rig.json", kind: "synthetic-quadruped" };
  await writeFile(profile, JSON.stringify(target));
  assert.equal(await run("rig", stagedArgs), await run("rig", pickedArgs));
});
