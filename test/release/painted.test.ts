import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import type { Routes } from "../../src/routes.ts";
import script from "../fixtures/painted-script.ts";
import { decodePng } from "../../src/image/raster.ts";
import { drawing } from "../fixtures/painted-script.ts";
import { fileURLToPath } from "node:url";
import "../fixtures/command-directory.ts";
import {
  readDigitalSourceType,
  DIGITAL_SOURCE_TYPES,
  readMarkedCallsSha256,
} from "../../src/metadata.ts";
import { callsSha256 } from "../../src/library/canonical.ts";
import { approve } from "../fixtures/env.ts";
import { Client } from "@modelcontextprotocol/client";
import assert from "node:assert/strict";
import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { cli } from "../../src/testing/cli.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

async function setup() {
  const w = await syntheticWorld();
  await writeFile(join(w.bibleDir, "refs/fern-sheet.png"), drawing());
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
  await writeFile(profile, JSON.stringify({ ...w.profile, style: { color: { rule: "palette" } } }));
  const providerScript = fileURLToPath(new URL("../fixtures/painted-script.ts", import.meta.url));
  approve(providerScript);
  const args = { subject: "fern", profile, bible, cycles: "walk,wave", runs: w.runsDir };
  async function run(...argv: string[]) {
    const r = await cli([...argv, "--json"]);
    assert.equal(r.code, 0, r.stderr + r.stdout.slice(0, 500));
    return JSON.parse(r.stdout);
  }
  const command = [
    "puppet",
    "--provider-script",
    providerScript,
    ...Object.entries(args).flatMap(([key, v]) => ["--" + key, v]),
  ];
  return { w, args, run, command, providerScript };
}

test("forecast bounds one sheet retry and two joint corrections for all cycles, MCP stages and pick binds edited pictures", async () => {
  const { w, args, run, command, providerScript } = await setup();
  assert.notEqual((await cli([...command, "--cap", "0.0001"])).code, 0);
  const result = await run(...command, "--dry-run");
  assert.deepEqual(
    result.plan.perCall
      .filter((c: { operation: string }) => c.operation.startsWith("puppet-"))
      .map((c: { purpose: string }) => c.purpose),
    [
      "facing",
      "parts",
      "sheet",
      "label sheet",
      "repaint",
      "label repaint",
      "joints",
      "correction 1",
      "correction 2",
    ],
  );
  const client = new Client({ name: "puppet-test", version: "1" });
  await connectMcp(client, { providerScript });
  const response = await client
    .callTool({ name: "puppet", arguments: args })
    .finally(() => client.close());
  const stage = response.structuredContent as Awaited<ReturnType<typeof run>>;
  assert.ok(stage?.rig, JSON.stringify(response).slice(0, 800));
  assert.equal(stage.rig.parts[0].rest, 20, JSON.stringify(response).slice(0, 600));
  assert.equal(stage.warnings.length, 3);
  assert.deepEqual(Object.keys(stage.rig.cycles), ["walk", "wave"]);
  const dir = join(stage.runDir, "parts");
  const closed = decodePng(await readFile(join(dir, "shut.png")));
  assert.deepEqual([closed.width, closed.height], [15, 34]);
  assert.equal(stage.previews[0].path, stage.review);
  const before = await readFile(stage.review);
  const firstWalk = await readFile(stage.animation);
  const target = join(w.dir, "assets", "characters", "bundle");
  const pick = ["pick", "--candidate", "c1", "--run", stage.runDir, "--target", target];
  const edit = ["puppet-edit", "--run", stage.runDir];
  await writeFile(stage.review, drawing());
  assert.notEqual((await cli(pick)).code, 0);
  await rm(stage.review);
  assert.notEqual((await cli(pick)).code, 0);
  const moved = await run(...edit, "--path", "parts.0.rest", "--value", "45");
  assert.equal(moved.rig.parts[0].rest, 45);
  assert.notDeepEqual(await readFile(stage.review), before);
  assert.notDeepEqual(await readFile(stage.animation), firstWalk);
  const file = join(dir, "rig.json");
  await writeFile(file, JSON.stringify({ ...moved.rig, height: 19 }));
  assert.notEqual((await cli(pick)).code, 0);
  await run(...edit, "--rig", file);
  assert.notEqual((await cli([...pick, "--accept-fault", "any"])).code, 0);
  const path = join(stage.runDir, "puppet.json");
  const original = await readFile(path, "utf8");
  const state = JSON.parse(original);
  const call = state.provenance.calls.find(
    (c: { operation: string }) => c.operation === "puppet-paint",
  );
  for (const grant of [undefined, { ...call.outputGrant, commercial: false, relabel: false }]) {
    call.outputGrant = grant;
    await writeFile(path, JSON.stringify(state));
    assert.equal((await cli(pick)).code, 7);
  }
  await writeFile(path, original);
  await run(...pick);
  const rig = JSON.parse(await readFile(join(target, "rig.json"), "utf8"));
  assert.equal(rig.height, 19);
  assert.equal(rig.provenance.calls.length, 7);
  const local = await run(...command, "--rig", file);
  assert.equal(local.spentUsd, 0);
  assert.deepEqual(local.rig, { ...moved.rig, height: 19 });
  assert.ok(
    rig.provenance.referenceLicenses.some((r: { name: string }) => r.name === "fern-sheet.png"),
  );
  for (const ref of rig.provenance.referenceLicenses) assert.equal(ref.path, undefined);
  assert.equal(rig.provenance.license, w.profile.license);
  assert.equal(rig.provenance.outputGrant.commercial, true);
  for (const file of Object.values<string>(rig.images)) {
    const image = await readFile(join(target, file));
    assert.equal(readDigitalSourceType(image, "image/png"), DIGITAL_SOURCE_TYPES.generated);
    assert.equal(readMarkedCallsSha256(image, "image/png"), callsSha256(rig.provenance));
  }
  assert.ok((await readFile(join(target, "puppet.js"))).length);
});

test("a supplied list bypasses planning and both failed sheets survive the refusal", async () => {
  const { w, command, run } = await setup();
  const file = join(w.dir, "parts.json");
  await writeFile(
    file,
    JSON.stringify([{ name: "bud", pictures: { shut: "joined-fixture", wide: "open" } }]),
  );
  const args = [...command, "--parts", file];
  const plan = await run(...args, "--dry-run");
  assert.equal(
    plan.plan.perCall.filter((c: { operation: string }) => c.operation === "puppet-joints").length,
    5,
  );
  const result = await cli([...args, "--json"]);
  assert.notEqual(result.code, 0);
  const { runDir } = JSON.parse(result.stdout);
  for (const i of [1, 2])
    assert.deepEqual(
      new Uint8Array(await readFile(join(runDir, "sheet-" + i + ".png"))),
      drawing(),
    );
  await assert.rejects(readFile(join(runDir, "review.png")), { code: "ENOENT" });
});

test("a length stop is reported before interpreting incomplete JSON", async () => {
  const provider = new ScriptedProvider({
    image: script.image,
    vision: () => ({ text: "{", finishReason: "length" }),
  });
  const routes = {
    "puppet-joints": { provider: "p", model: "m", estimatedCostUsd: 0.1 },
  } as unknown as Routes;
  const caller = new Caller({ provider, providerName: "p", budget: new Budget(1), routes });
  await assert.rejects(
    caller.vision("puppet-joints", "pins", [], { json: true, requireComplete: true }),
    { providerCode: "length" },
  );
});
