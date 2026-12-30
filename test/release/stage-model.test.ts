import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gitTarget } from "../fixtures/git.ts";
import { configureStill } from "../fixtures/library-stage.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import type { RunRecord } from "../../src/loop.ts";

const script = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
approve(script);
const pro = "google/gemini-3-pro-image";
const gpt = "openai/gpt-image-2.6-sunburst";

async function fixture() {
  const world = await syntheticWorld();
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  const runs = join(world.dir, "comparisons");
  await writeFile(
    spec,
    JSON.stringify({
      kind: "still",
      animationFamily: "shelter",
      assetId: "lantern",
      subject: "fern",
    }),
  );
  await writeStyleBible(bible, world.bible);
  configureStill(world.profile, "props");
  await writeFile(profile, JSON.stringify(world.profile));
  const args = { spec, bible, profile, runs, candidates: 1 };
  const stage = (...flags: string[]) =>
    cli([
      "stage",
      ...Object.entries(args).flatMap(([k, v]) => ["--" + k, String(v)]),
      "--provider-script",
      script,
      "--json",
      ...flags,
    ]);
  return { args, stage, target: realpathSync(world.targetDir) };
}

const pick = (dir: string, id: string, target: string) =>
  cli(["pick", "--run", dir, "--candidate", id, "--target", target, "--json"]);

test("resuming a partial multi-model run preserves its child pick", async (t) => {
  const { stage, args, target } = await fixture();
  args.candidates = 2;
  gitTarget(target);
  t.mock
    .method(ScriptedProvider.prototype, "analyzeImages")
    .mock.mockImplementationOnce(async () => {
      throw new Error("offline");
    }, 1);
  const repeat = async () => {
    const result = JSON.parse((await stage("--model", pro, "--model", gpt)).stdout);
    return result.runs[0];
  };
  const { runDir, candidates } = await repeat();
  assert.equal(candidates.length, 1);
  const result = await pick(runDir, candidates[0].id, target);
  assert.equal(result.code, 0, result.stdout);
  const read = async () => JSON.parse(await readFile(join(runDir, "run.json"), "utf8")).picked;
  const picked = await read();
  assert.ok(picked);
  assert.equal((await repeat()).candidates.length, 2);
  assert.deepEqual(await read(), picked);
});

test("repeated --model stages one pickable run each with one policy check", async () => {
  const { stage, args } = await fixture();
  const flags = ["--model", pro, "--model", gpt];
  const dry = await stage(...flags, "--dry-run");
  assert.equal(dry.code, 0, dry.stdout);
  const plan = JSON.parse(dry.stdout);
  const estimate = await cli([
    "estimate",
    "stage",
    "--args",
    JSON.stringify({ ...args, model: [pro, gpt] }),
    "--provider-script",
    script,
    "--json",
  ]);
  assert.equal(estimate.code, 0, estimate.stdout);
  assert.equal(JSON.parse(estimate.stdout).digest, plan.digest);
  assert.equal(
    plan.jobs.find((j: { operation: string }) => j.operation === "prompt-policy").count,
    1,
  );
  const result = await stage(...flags);
  assert.equal(result.code, 0, result.stdout);
  const { runs, runDir: parent } = JSON.parse(result.stdout);
  const { confirmation } = JSON.parse(await readFile(join(parent, "run.json"), "utf8"));
  assert.equal(confirmation.digest, plan.digest);
  assert.equal(confirmation.forecastUsd, plan.forecastUsd);
  assert.deepEqual(
    runs.map((r: { model: string }) => r.model),
    [pro, gpt],
  );
  assert.notEqual(runs[0].runDir, runs[1].runDir);
  for (const { model, runDir } of runs) {
    const record: RunRecord = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
    assert.deepEqual(record.confirmation, confirmation);
    assert.equal(
      record.candidates[0]!.provenance.calls.find((c) => c.operation === "still")!.model,
      model,
    );
  }
});

test("the cap covers both models together", async () => {
  const { stage, args } = await fixture();
  const flags = ["--model", pro, "--model", gpt];
  const cap = Math.max(
    ...(await Promise.all(
      [pro, gpt].map(
        async (model) =>
          JSON.parse((await stage("--model", model, "--dry-run")).stdout).forecastUsd,
      ),
    )),
  );
  const refused = await stage(...flags, "--cap", String(cap));
  assert.equal(JSON.parse(refused.stdout).error.code, "cap_refused");
  assert.equal(existsSync(args.runs), false);
});
