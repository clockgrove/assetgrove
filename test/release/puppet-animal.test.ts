import { drawing } from "../fixtures/puppet-script.ts";
import { fileURLToPath } from "node:url";
import "../fixtures/command-directory.ts";
import { approve, ledgerPath, useAttended, useHeadless } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { animalPrompt } from "../../src/puppet/stage.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("quadruped forecasts and stages eight parts with two independent pin readings", async () => {
  const w = await syntheticWorld();
  await writeFile(join(w.bibleDir, "refs/fern-sheet.png"), drawing(true));
  const bible = await syntheticBibleMd(w, (b) => {
    b.identities.fern = {
      approved: true,
      version: "1",
      turnaround: "refs/fern-turnaround.png",
      references: ["refs/fern-sheet.png"],
      signatureFeatures: ["scarf"],
      proportions: "two heads tall",
      palette: ["#c86432"],
    };
    b.anchors.positive.find((a) => a.path === "refs/fern-sheet.png")!.view = "left";
  });
  const profile = join(w.dir, "profile.json");
  await writeFile(profile, JSON.stringify(w.profile));
  const providerScript = fileURLToPath(new URL("../fixtures/animal-script.ts", import.meta.url));
  approve(providerScript);
  const args = { subject: "fern", profile, bible, runs: w.runsDir };
  async function run(...argv: string[]) {
    const r = await cli([...argv, "--json"]);
    assert.equal(r.code, 0, r.stderr + r.stdout.slice(0, 500));
    return JSON.parse(r.stdout);
  }
  const command = [
    "puppet",
    "--quadruped",
    "--provider-script",
    providerScript,
    ...Object.entries(args).flatMap(([key, v]) => ["--" + key, v]),
  ];
  assert.notEqual((await cli([...command, "--cap", "0.0001"])).code, 0);
  const result = await run(...command, "--dry-run");
  const gemini = ((Buffer.byteLength(animalPrompt) + 3 * 1120) * 1.5 + 16000 * 7.5) / 1e6;
  assert.deepEqual(
    result.plan.perCall
      .filter((c: { operation: string }) => c.operation.startsWith("puppet-pins-"))
      .map((c: { model: string; estimatedCostUsd: number }) => [c.model, c.estimatedCostUsd]),
    [
      ["google/gemini-3.8-flash", gemini],
      ["openai/gpt-6.1-terra", 0.02],
    ],
  );
  useAttended();
  assert.equal(
    JSON.parse((await cli([...command, "--json"])).stdout).error.code,
    "confirmation_required",
  );
  useHeadless();
  const stage = await run(...command);
  const state = JSON.parse(await readFile(join(stage.runDir, "puppet.json"), "utf8"));
  assert.equal(state.provenance.calls.length, 12);
  assert.equal(state.provenance.answers.length, 2);
  assert.equal(stage.rig.joints.tail.x, 360);
  assert.equal(stage.rig.pins.arm.bottom.y, 730);
  assert.equal(stage.warnings.length, 1);
  assert.ok(stage.warnings[0].split(" ").includes("tail"));
  assert.deepEqual(stage.warnings[0].match(/\d+(?:\.\d+)?/g), ["280.0"]);
  assert.ok((await readFile(stage.review)).length);
  for (const key of ["head", "open", "body", "arm", "forearm", "thigh", "shin", "tail"])
    assert.ok((await readFile(join(stage.runDir, key + ".png"))).length);
  const reserves = (await readFile(ledgerPath, "utf8"))
    .split("\n")
    .filter(
      (row) => row.includes('"reserve"') && /:(edit|puppet-clean|puppet-pins-[ab]):/.test(row),
    );
  assert.equal(reserves.length, 12);
  const estimate = result.plan.perCall.find(
    (c: { operation: string }) => c.operation === "edit",
  ).estimatedCostUsd;
  assert.ok(estimate >= 0.1078);
  assert.deepEqual(
    reserves.filter((row) => row.includes(":edit:")).map((row) => JSON.parse(row).amountUsd),
    Array(3).fill(estimate),
  );
  assert.equal(
    JSON.parse(reserves.find((row) => row.includes(":puppet-pins-a:"))!).amountUsd,
    gemini,
  );
  assert.equal(
    JSON.parse(reserves.find((row) => row.includes(":puppet-pins-b:"))!).amountUsd,
    0.02,
  );
  assert.deepEqual(stage.faults, []);
  const edit = [
    "puppet-edit",
    "--run",
    stage.runDir,
    "--joint",
    "tail",
    "--x",
    "355",
    "--y",
    "390",
  ];
  assert.equal((await run(...edit)).rig.joints.tail.x, 355);
  const knee = (y: number) =>
    run("puppet-edit", "--run", stage.runDir, "--joint", "knee", "--x", "465", "--y", String(y));
  const before = await readFile(ledgerPath, "utf8");
  const misread = await knee(850);
  assert.ok(
    misread.faults.some(
      (f: { name: string; part: string }) => f.name === "reach" && f.part === "shin",
    ),
  );
  assert.ok((await readFile(misread.animation)).length);
  assert.deepEqual((await knee(730)).faults, []);
  assert.equal(await readFile(ledgerPath, "utf8"), before);
  const target = join(w.dir, "dog");
  await run("pick", "--candidate", "c1", "--target", target, "--run", stage.runDir);
  assert.equal(
    JSON.parse(await readFile(join(target, "rig.json"), "utf8")).images.tail,
    "tail.png",
  );
});
