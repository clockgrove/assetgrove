import "../fixtures/command-directory.ts";
import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { decodePng, encodePng } from "../../src/image/raster.ts";
import { sha256 } from "../../src/request.ts";
import { writeSettings, ledgerPath } from "../fixtures/env.ts";
import { drawing } from "../fixtures/puppet-script.ts";
import { puppetFixture } from "../fixtures/puppet.ts";

function requiredCost(calls: { optional?: boolean; estimatedCostUsd: number }[]) {
  return calls.filter((c) => !c.optional).reduce((sum, c) => sum + c.estimatedCostUsd, 0);
}

async function setup(model: string, edit = "paint", workItemUsd?: number) {
  const animal = model === "stumps" || model === "clean";
  const { run, command } = await puppetFixture(
    animal,
    ["short", "rear"].includes(edit) ? edit : "",
  );
  writeSettings({
    ...(workItemUsd && { caps: { workItemUsd } }),
    routes: {
      "puppet-clean": { provider: "scripted", model, estimatedCostUsd: 0.01 },
      edit: { provider: "scripted", model: edit, estimatedCostUsd: 0.1 },
    },
  });
  return async (...extra: string[]) => {
    const fields = await run(...command, ...extra);
    if (fields.plan) return fields;
    return {
      ...fields,
      state: JSON.parse(await readFile(join(fields.runDir, "puppet.json"), "utf8")),
    };
  };
}

test("selective round continues a still faulty correction from its latest paint", async () => {
  const run = await setup("arm");
  const first = await run();
  assert.deepEqual(first.state.repaint, ["arm"]);
  assert.equal(first.state.provenance.corrections.length, 1);
  const next = await run("--round", "2");
  assert.deepEqual(next.state.repaint, []);
  const paint = decodePng(await readFile(join(next.runDir, "lift-arm.png")));
  assert.equal(paint.data[4 * (600 * 1024 + 500)], 122);
  assert.equal(next.state.paintHashes.body, first.state.paintHashes.body);
  assert.deepEqual(
    next.state.provenance.corrections.map((c: { part: string }) => c.part),
    ["arm", "arm"],
  );
});

test("a corrected body mark clears the warning", async () => {
  const run = await setup("mark");
  const { state, warnings } = await run();
  assert.equal(state.bodyMark, false);
  assert.equal(warnings.length, 1);
  assert.deepEqual(state.repaint, []);
  assert.equal(state.provenance.corrections[0].part, "body");
});

test("stumps trigger one recorded body edit and three rechecks before free replay", async () => {
  const run = await setup("stumps");
  const { state, runDir } = await run();
  assert.deepEqual(state.findings, ["stumps"]);
  assert.deepEqual(state.repaint, ["body"]);
  assert.equal(state.provenance.calls.length, 17);
  const [correction] = state.provenance.corrections;
  const expected = decodePng(drawing(true, "body"));
  expected.data[4 * (600 * 1536 + 500)] = 121;
  assert.equal(correction.sha256, sha256(encodePng(expected)));
  assert.equal(correction.part, "body");
  assert.ok(correction.prompt.length > 0 && state.provenance.prompt.includes(correction.prompt));
  const ledger = await readFile(ledgerPath, "utf8");
  assert.equal((await run()).runDir, runDir);
  assert.equal(await readFile(ledgerPath, "utf8"), ledger);
  const next = await run("--round", "2");
  assert.deepEqual(next.state.repaint, []);
  assert.equal(next.state.provenance.corrections[1].prompt, correction.prompt);
});

test("unusable replies leave the faulty paint in the puppet", async () => {
  for (const edit of ["ratio", "empty", "moved"]) {
    const run = await setup("arm", edit);
    const { state } = await run();
    assert.deepEqual(state.repaint, ["arm"]);
    assert.equal(state.provenance.corrections[0].used, false);
    assert.equal(state.paintHashes.arm, sha256(drawing(false, "arm")));
  }
});

for (const edit of ["slide", "small"]) {
  test(`unusable ${edit} body correction preserves its position and mark`, async () => {
    const run = await setup("mark", edit);
    const { state } = await run();
    assert.equal(state.provenance.corrections[0].used, false);
    assert.equal(state.bodyMark, true);
    assert.equal(state.paintHashes.body, sha256(drawing(false, "body")));
  });
}

test("unusable missing image keeps the puppet and replays without spending", async () => {
  const run = await setup("stumps", "missing");
  const { state, runDir } = await run();
  assert.deepEqual(state.repaint, ["body"]);
  assert.equal(state.paintHashes.body, sha256(drawing(true, "body")));
  assert.equal(state.provenance.corrections[0].used, false);
  assert.equal(state.provenance.corrections[0].sha256, sha256(new Uint8Array()));
  const { calls, requestIds } = state.provenance;
  assert.equal(calls[requestIds.indexOf("paid-empty")]?.costUsd, 0.07);
  const ledger = await readFile(ledgerPath, "utf8");
  assert.equal((await run()).runDir, runDir);
  assert.equal(await readFile(ledgerPath, "utf8"), ledger);
});

test("an arm can shed a larger torso fragment", async () => {
  const run = await setup("arm", "torso");
  const { state } = await run();
  assert.equal(state.provenance.corrections[0].used, true);
  const arm = decodePng(drawing(false, "arm"));
  arm.data[4 * (600 * arm.width + 500)] = 121;
  assert.equal(state.paintHashes.arm, sha256(encodePng(arm)));
});

for (const animal of [true, false]) {
  test(`joined ${animal ? "animal" : "person"} parts get individual lifts before corrections`, async () => {
    const run = await setup(animal ? "stumps" : "arm", "joined");
    const { plan } = await run("--dry-run");
    const mandatory = requiredCost(plan.perCall);
    const { state } = await run("--cap", String(mandatory + 0.2));
    const keys = animal ? ["head", "arm"] : ["head", "thigh"];
    for (const key of keys)
      assert.equal(state.provenance.editHashes[key], sha256(drawing(animal, key)));
    const edits = state.provenance.calls.filter(
      (c: { operation: string }) => c.operation === "edit",
    );
    assert.equal(edits.length, animal ? 5 : 6);
    assert.deepEqual(state.repaint, [animal ? "body" : "arm"]);
    assert.deepEqual(state.provenance.corrections, []);
  });
}

test("first run pays for policy and starts when only mandatory jobs fit the work item", async () => {
  const run = await setup("clean", "paint", 0.7);
  const { forecastUsd } = await run("--dry-run");

  assert.ok(forecastUsd > 0.75);
  const stage = await run("--cap", "0.75", "--work-item", "fresh-puppet");
  let spent = 0;
  for (const call of stage.state.provenance.calls) spent += call.costUsd;
  assert.ok(Math.abs(stage.spentUsd - spent - 0.001) < 1e-9);
  assert.ok(stage.spentUsd <= 0.7);
  assert.deepEqual(stage.state.repaint, []);
});

test("optional calls are priced and skipped under a tight cap", async () => {
  const run = await setup("arm");
  const { plan, forecastUsd, jobs } = await run("--dry-run");
  const optional = plan.perCall.filter((c: { optional?: boolean }) => c.optional);
  assert.equal(optional.length, 11);
  assert.equal(jobs.filter((j: { optional?: boolean }) => j.optional).length, 11);
  const mandatory = requiredCost(plan.perCall);
  assert.ok(Math.abs(forecastUsd - mandatory - 0.65) < 1e-9);
  const stage = await run("--cap", String(mandatory));
  assert.ok(Math.abs(stage.spentUsd - mandatory) < 1e-9);
  assert.equal(stage.warnings.length, 2);
  assert.deepEqual(stage.state.repaint, ["arm"]);
  assert.deepEqual(stage.state.provenance.corrections, []);
});

test("short tail survives a separate lift", async () => {
  const run = await setup("stumps", "short");
  const { state } = await run();
  assert.equal(state.paintHashes.tail, sha256(drawing(true, "tail", "short")));
});

test("ledger leaves room for pin readings before corrections", async () => {
  const run = await setup("stumps", "paint", 0.56);
  const { state } = await run("--work-item", "limited");
  assert.deepEqual(state.repaint, ["body"]);
  assert.deepEqual(state.provenance.corrections, []);
});

test("rear edge hind leg beside a separate tail needs no extra edit", async () => {
  const run = await setup("clean", "rear");
  const { state } = await run();
  const edits = state.provenance.calls.filter((c: { operation: string }) => c.operation === "edit");
  assert.equal(edits.length, 3);
});

test("hanging tails stage at the mandatory cap without separate lifts", async () => {
  for (const edit of ["tail78", "tail85"]) {
    const run = await setup("clean", edit);
    const { plan } = await run("--dry-run");
    const mandatory = requiredCost(plan.perCall);
    const { state } = await run("--cap", String(mandatory));
    assert.equal(state.paintHashes.tail, sha256(drawing(true, "tail", edit)));
    assert.equal(
      state.provenance.calls.filter((c: { operation: string }) => c.operation === "edit").length,
      3,
    );
  }
});

test("a spare standing leg cannot displace the tail", async () => {
  const run = await setup("clean", "spare");
  const { state } = await run();
  assert.equal(state.paintHashes.tail, sha256(drawing(true, "tail")));
});

test("journaled separate lifts and corrections survive a tight ledger on resume", async () => {
  const run = await setup("stumps", "joined", 0.86);
  const args = ["--work-item", "resume"];
  const { runDir, state } = await run(...args);
  assert.equal(state.provenance.corrections.length, 1);
  const ledger = await readFile(ledgerPath, "utf8");
  for (const file of ["state.json", "run.json", "puppet.json"]) await rm(join(runDir, file));
  const resumed = await run(...args);
  assert.deepEqual(resumed.state.paintHashes, state.paintHashes);
  assert.deepEqual(resumed.state.provenance.corrections, state.provenance.corrections);
  assert.equal(await readFile(ledgerPath, "utf8"), ledger);
});
