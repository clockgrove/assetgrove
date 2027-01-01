import { runCommand } from "../../src/commands/runner.ts";
import { confirmCommand } from "../../src/commands/confirm.ts";
import { loadSettings } from "../../src/settings.ts";
import { fileURLToPath } from "node:url";
import "../fixtures/command-directory.ts";
import { approve } from "../fixtures/env.ts";
import { Client } from "@modelcontextprotocol/client";
import assert from "node:assert/strict";
import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { cli } from "../../src/testing/cli.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("puppet quotes three calls, stages over MCP and gates browser pick on the edited review", async () => {
  const w = await syntheticWorld();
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
  const providerScript = fileURLToPath(new URL("../fixtures/puppet-script.ts", import.meta.url));
  approve(providerScript);
  const args = { subject: "fern", profile, bible, held: "cup", runs: w.runsDir };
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
  assert.notEqual((await cli([...command, "--cap", "0.0001"])).code, 0);
  const result = await run(...command, "--dry-run");
  assert.deepEqual(
    result.plan.perCall
      .filter((c: { operation: string }) => c.operation === "vision")
      .map((c: { model: string }) => c.model),
    ["google/gemini-3.8-flash", "openai/gpt-6.1-terra"],
  );
  const client = new Client({ name: "puppet-test", version: "1" });
  await connectMcp(client, { providerScript });
  const response = await client
    .callTool({ name: "puppet", arguments: args })
    .finally(() => client.close());
  const stage = response.structuredContent as Awaited<ReturnType<typeof run>>;
  assert.ok(stage?.rig, JSON.stringify(response).slice(0, 600));
  assert.equal(stage.rig.joints.hip.x, 20);
  assert.equal(stage.warnings.length, 1);
  assert.deepEqual(stage.faults, []);
  assert.equal(stage.previews[0].path, stage.review);
  const before = await readFile(stage.review);
  const firstWalk = await readFile(stage.animation);
  const target = join(w.dir, "bundle");
  const pick = ["pick", "--candidate", "c1", "--run", stage.runDir, "--target", target];
  const edit = ["puppet-edit", "--run", stage.runDir];
  await rm(stage.review);
  assert.notEqual((await cli(pick)).code, 0);
  const moved = await run(...edit, "--joint", "shoulder", "--x", "24", "--y", "20");
  assert.deepEqual(
    moved.faults.map((f: { name: string }) => f.name),
    ["shoulder-back"],
  );
  assert.notEqual((await cli(pick)).code, 0);
  const accept = [...pick.slice(0, -1), target + "-accepted", "--accept-fault", "shoulder-back"];
  const pending = JSON.parse((await cli([...accept, "--json"])).stdout).error;
  assert.equal(pending.code, "confirmation_required");
  const person = await runCommand(
    confirmCommand,
    { id: pending.confirmation.id },
    {
      settings: loadSettings(),
      log: () => {},
      prompt: { method: "tty", confirm: async () => true },
    },
  );
  assert.equal(person.exitCode, 0, person.error?.message);
  await run(...accept);
  await run(...edit, "--joint", "shoulder", "--x", "14", "--y", "20");
  await run(...edit, "--limb", "thigh", "--length", "55");
  assert.notDeepEqual(await readFile(stage.review), before);
  assert.notDeepEqual(await readFile(stage.animation), firstWalk);
  const reused = await run(...command);
  assert.equal(reused.reused, true);
  assert.equal(reused.rig.lengths.thigh, 55);
  await run(...pick);
  const rig = JSON.parse(await readFile(join(target, "rig.json"), "utf8"));
  assert.equal(rig.lengths.thigh, 55);
  assert.equal(rig.provenance.calls.length, 3);
  assert.equal(rig.images.held, "held.png");
  assert.ok((await readFile(join(target, "puppet.js"))).length);
});
