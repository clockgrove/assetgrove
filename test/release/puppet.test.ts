import { decodePng, getPixel } from "../../src/image/raster.ts";
import { transform } from "../../src/puppet/geometry.ts";
import { layers, type Rig } from "../../src/puppet/runtime.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { confirmCommand } from "../../src/commands/confirm.ts";
import { loadSettings } from "../../src/settings.ts";
import { drawing } from "../fixtures/puppet-script.ts";
import { fileURLToPath } from "node:url";
import "../fixtures/command-directory.ts";
import {
  readDigitalSourceType,
  DIGITAL_SOURCE_TYPES,
  readMarkedCallsSha256,
} from "../../src/metadata.ts";
import { callsSha256 } from "../../src/library/canonical.ts";
import { approve, writeSettings } from "../fixtures/env.ts";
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
  await writeFile(join(w.bibleDir, "refs/fern-sheet.png"), drawing(false));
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
  return { w, args, run, command, providerScript };
}

test("people labelled left face right and bend both knees forward at every tenth of the walk", async () => {
  for (const view of ["approved", "open"]) {
    const { w, run, command } = await setup();
    // The open fixture has the same silhouette facing right.
    await writeFile(join(w.bibleDir, "refs/fern-sheet.png"), drawing(false, view));
    const { runDir } = await run(...command);
    const { rig }: { rig: Rig } = JSON.parse(await readFile(join(runDir, "puppet.json"), "utf8"));
    const read = async (name: string) => decodePng(await readFile(join(runDir, name + ".png")));
    const parts = {
      head: await read("head"),
      open: await read("open"),
      body: await read("body"),
      arm: await read("arm"),
      forearm: await read("forearm"),
      thigh: await read("thigh"),
      shin: await read("shin"),
    };
    for (const image of [parts.head, await read("side")]) {
      assert.equal(getPixel(image, 660, 200)[3], 255);
      assert.equal(getPixel(image, 363, 200)[3], 0);
    }
    for (let i = 0; i < 10; i++) {
      const frame = layers(rig, parts, (rig.stride * i) / 10);
      for (const far of [false, true]) {
        const point = (part: "thigh" | "shin", pin: "top" | "bottom") => {
          const { x, y } = rig.pins[part][pin];
          return transform(frame.find((l) => l.part === part && l.far === far)!, x, y);
        };
        const hip = point("thigh", "top"),
          knee = point("thigh", "bottom"),
          ankle = point("shin", "bottom");
        assert.ok((ankle.x - knee.x) * (knee.y - hip.y) <= (ankle.y - knee.y) * (knee.x - hip.x));
      }
    }
  }
});

test("puppet retries only the malformed reading without repainting", async () => {
  const { command, run, w } = await setup();
  writeSettings({
    routes: {
      "puppet-pins-a": { provider: "scripted", model: "reader-a", estimatedCostUsd: 0.11 },
      "puppet-pins-b": { provider: "scripted", model: "reader-b", estimatedCostUsd: 0.12 },
    },
  });
  const custom = await run(...command, "--dry-run");
  assert.deepEqual(
    custom.plan.perCall
      .filter((c: { operation: string }) => c.operation.startsWith("puppet-pins-"))
      .map((c: { model: string; estimatedCostUsd: number }) => [c.model, c.estimatedCostUsd]),
    [
      ["reader-a", 0.11],
      ["reader-b", 0.12],
    ],
  );

  assert.equal((await cli(command)).code, 2);
  const resumed = await run(...command);
  const saved = JSON.parse(await readFile(join(resumed.runDir, "puppet.json"), "utf8"));
  assert.equal(saved.rig.joints.knee.y, 1100);
  assert.ok(
    saved.provenance.requestIds.includes("reader-a-repaints-0-second-1"),
    JSON.stringify(saved.provenance.requestIds),
  );
  assert.ok(saved.provenance.requestIds.includes("reader-b-repaints-0-second-1"));
  assert.equal(
    (await cli(["pick", "--run", resumed.runDir, "--target", join(w.dir, "unlicensed")])).code,
    7,
  );
  const outputGrant = {
    license: "LicenseRef-studio",
    plan: "studio",
    commercial: true,
    relabel: true,
  };
  for (const key of ["a", "b"]) {
    const operation = "puppet-pins-" + key;
    const model = "reader-" + key;
    writeSettings({
      routes: { [operation]: { provider: "scripted", model, estimatedCostUsd: 0.11, outputGrant } },
    });
    const declared = await run(
      "runs",
      "declare-grant",
      resumed.runDir,
      "--route",
      "scripted:" + operation + ":" + model,
      "--by",
      "Example",
    );
    assert.equal(declared.updated, 1);
  }
  const target = join(w.dir, "licensed");
  await run(
    "pick",
    "--candidate",
    "c1",
    "--run",
    resumed.runDir,
    "--target",
    target,
    ...resumed.faults.flatMap((f: { name: string }) => ["--accept-fault", f.name]),
  );
  const { provenance } = JSON.parse(await readFile(join(target, "rig.json"), "utf8"));
  assert.deepEqual(provenance.requestIds, saved.provenance.requestIds);
  assert.equal(
    provenance.calls.filter(
      (c: { outputGrantDeclaration?: { by: string } }) =>
        c.outputGrantDeclaration?.by === "Example",
    ).length,
    2,
  );
});

test("puppet quotes every edit and decision, stages over MCP and gates browser pick on the edited review", async () => {
  const { w, args, run, command, providerScript } = await setup();
  assert.notEqual((await cli([...command, "--cap", "0.0001"])).code, 0);
  const result = await run(...command, "--dry-run");
  assert.equal(
    result.plan.perCall.find((c: { operation: string }) => c.operation === "puppet-clean").purpose,
    "facing",
  );
  assert.deepEqual(
    result.plan.perCall
      .filter((c: { operation: string }) => c.operation.startsWith("puppet-pins-"))
      .map((c: { model: string }) => c.model),
    ["google/gemini-3.8-flash", "openai/gpt-6.1-terra"],
  );
  assert.deepEqual(
    result.plan.perCall
      .filter((c: { operation: string }) => c.operation === "edit")
      .map((c: { purpose: string }) => c.purpose),
    [
      "body",
      "arm",
      "head and near leg",
      "open mouth",
      "held object",
      "possible separate lift of head",
      "possible separate lift of thigh",
      ...["body", "head", "arm", "thigh"].map((part) => "possible correction of " + part),
    ],
  );
  assert.deepEqual(
    result.plan.perCall
      .filter((c: { operation: string }) => c.operation === "puppet-clean")
      .map((c: { model: string }) => c.model),
    Array(11).fill("google/gemini-decision-2"),
  );
  const client = new Client({ name: "puppet-test", version: "1" });
  await connectMcp(client, { providerScript });
  const response = await client
    .callTool({ name: "puppet", arguments: args })
    .finally(() => client.close());
  const stage = response.structuredContent as Awaited<ReturnType<typeof run>>;
  assert.ok(stage?.rig, JSON.stringify(response).slice(0, 600));
  assert.equal(stage.rig.joints.hip.x, 512);
  assert.equal(stage.warnings.length, 1);
  assert.deepEqual(stage.faults, []);
  assert.equal(stage.previews[0].path, stage.review);
  const before = await readFile(stage.review);
  const firstWalk = await readFile(stage.animation);
  const target = join(w.dir, "assets", "characters", "bundle");
  const pick = ["pick", "--candidate", "c1", "--run", stage.runDir, "--target", target];
  const edit = ["puppet-edit", "--run", stage.runDir];
  assert.notEqual((await cli([...edit, "--limb", "shin", "--length", "58"])).code, 0);
  await rm(stage.review);
  assert.notEqual((await cli(pick)).code, 0);
  const shin = join(stage.runDir, "shin.png");
  const oldShin = await readFile(shin);
  const moved = await run(...edit, "--joint", "knee", "--x", "512", "--y", "1050");
  assert.equal(moved.rig.pins.shin.top.y, 1050);
  assert.notDeepEqual(await readFile(shin), oldShin);
  assert.notDeepEqual(await readFile(stage.review), before);
  assert.notDeepEqual(await readFile(stage.animation), firstWalk);
  const reused = await run(...command);
  assert.equal(reused.reused, true);
  assert.equal(reused.rig.lengths.thigh, 288);
  const path = join(stage.runDir, "puppet.json");
  const original = await readFile(path, "utf8");
  const state = JSON.parse(original);
  const call = state.provenance.calls.find((c: { operation: string }) => c.operation === "edit");
  for (const grant of [undefined, { ...call.outputGrant, commercial: false, relabel: false }]) {
    call.outputGrant = grant;
    await writeFile(path, JSON.stringify(state));
    assert.equal((await cli(pick)).code, 7);
  }
  await writeFile(path, original);
  await run(...pick);
  const rig = JSON.parse(await readFile(join(target, "rig.json"), "utf8"));
  assert.equal(rig.lengths.thigh, 288);
  assert.deepEqual(Object.keys(rig.provenance.editHashes).sort(), [
    "arm",
    "body",
    "group",
    "held",
    "open",
  ]);
  const player = await import(
    "data:text/javascript;base64," + (await readFile(join(target, "puppet.js"))).toString("base64")
  );
  const image = { width: 40, height: 40 };
  for (const [distance, talking] of [
    [undefined, false],
    [undefined, true],
    [rig.stride / 3, false],
  ] as const) {
    const layers = player.layers(rig, { head: image, open: image, shin: image }, distance, talking);
    const body = layers.findIndex((l: { part: string }) => l.part === "body");
    assert.equal(layers[body + 1].part, talking ? "open" : "head");
  }
  assert.equal(rig.provenance.calls.length, 13);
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
  assert.equal(rig.images.held, "held.png");
  assert.ok((await readFile(join(target, "puppet.js"))).length);
});

test("a dirty lift requires confirmation and only its edit is paid again", async () => {
  const { command, run, w } = await setup();
  writeSettings({
    routes: {
      "puppet-clean": {
        provider: "scripted",
        model: "dirty",
        estimatedCostUsd: 0.01,
        outputGrant: {
          license: "LicenseRef-studio",
          plan: "studio",
          commercial: true,
          relabel: true,
        },
      },
    },
  });
  const stage = await run(...command);
  assert.equal(stage.warnings.length, 2);
  assert.deepEqual(
    stage.faults.map((f: { name: string }) => f.name),
    ["repaint"],
  );
  const pick = [
    "pick",
    "--candidate",
    "c1",
    "--run",
    stage.runDir,
    "--target",
    join(w.dir, "accepted"),
  ];
  assert.equal((await cli(pick)).code, 2);
  const accept = [...pick, "--accept-fault", "repaint"];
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
  const next = [...command, "--round", "2"];
  const forecast = await run(...next, "--dry-run");
  assert.equal(
    forecast.plan.perCall.filter((c: { operation: string }) => c.operation === "edit").length,
    1,
  );
  assert.deepEqual(
    forecast.plan.perCall
      .filter((c: { operation: string }) => c.operation === "puppet-clean")
      .map((c: { purpose: string }) => c.purpose),
    ["possible recheck of arm"],
  );
  assert.equal((await run(...next)).warnings.length, 2);
});
