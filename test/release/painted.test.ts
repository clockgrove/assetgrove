import { createProvider } from "../../src/providers/adapter.ts";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import type { Routes } from "../../src/routes.ts";
import script, { specs } from "../fixtures/painted-script.ts";
import { review } from "../../src/puppet/review.ts";
import { shapes, combine } from "../../src/puppet/cut.ts";
import { createRaster, decodePng, encodePng } from "../../src/image/raster.ts";
import { drawing, plan } from "../fixtures/painted-script.ts";
import { fileURLToPath } from "node:url";
import "../fixtures/command-directory.ts";
import {
  embedDigitalSourceType,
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
  // Descriptions can be typed in place of names.
  const typed = JSON.stringify({ walk: "walk", wave: "wave" });
  const result = await run(...command.map((v) => (v === args.cycles ? typed : v)), "--dry-run");
  assert.equal((await cli([...command, "--cycles", "{walk"])).code, 2);
  assert.deepEqual(
    result.plan.perCall
      .filter((c: { operation: string }) => c.operation.startsWith("puppet-"))
      .map((c: { purpose: string }) => c.purpose),
    [
      "facing",
      "parts",
      "restore writing if mirrored",
      "check restored writing",
      "retry writing edit",
      "check retried writing",
      "sheet",
      "label sheet",
      "repaint",
      "label repaint",
      "check pictures",
      "repair picture",
      "check repair",
      "repair picture far",
      "check repair far",
      "joints",
      "correction 1",
      "correction 2",
    ],
  );
  assert.deepEqual(
    result.plan.reviewRepaint.perCall.map((c: { purpose: string }) => c.purpose),
    [
      "review repaint",
      "label review repaint",
      "check review repaint",
      "refit joints",
      "refit correction 1",
      "refit correction 2",
    ],
  );
  assert.deepEqual(
    result.plan.perCall
      .filter((c: { operation: string }) => c.operation === "puppet-joints")
      .map((c: { estimatedCostUsd: number }) => c.estimatedCostUsd),
    [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.45, 0.45, 0.45],
  );
  assert.deepEqual(
    result.plan.reviewRepaint.perCall
      .filter((c: { operation: string }) => c.operation === "puppet-joints")
      .map((c: { estimatedCostUsd: number }) => c.estimatedCostUsd),
    [0.1, 0.1, 0.45, 0.15, 0.15],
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
  assert.equal(stage.rig.parts[0].size, 0.9);
  assert.equal(stage.rig.cycles.wave.moments[0].angles.bud, 10);
  assert.equal(stage.rig.cycles.walk.moments[0].angles.bud, 30);
  assert.deepEqual(Object.keys(stage.rig.cycles), ["walk", "wave"]);
  const dir = join(stage.runDir, "parts");
  const closed = decodePng(await readFile(join(dir, "shut.png")));
  assert.deepEqual([closed.width, closed.height], [15, 34]);
  assert.equal(stage.previews[0].path, stage.review);
  const before = await readFile(stage.review);
  const wide = decodePng(await readFile(join(dir, "wide.png")));
  const side = decodePng(await readFile(join(stage.runDir, "side.png")));
  const rounds = stage.matches.map(
    (m: { after: number; overlap: number }) => m.after.toFixed(3) + " " + m.overlap.toFixed(3),
  );
  assert.equal(rounds.length, 3);
  assert.deepEqual(
    before,
    review(stage.rig, { shut: closed, wide }, side, [
      "Match overlap by round " + rounds.join("  "),
      "Check tilt",
      "look",
    ]),
  );
  const firstWalk = await readFile(stage.animation);
  const target = join(w.dir, "assets", "characters", "bundle");
  const pick = ["pick", "--candidate", "c1", "--run", stage.runDir, "--target", target];
  const edit = ["puppet-edit", "--run", stage.runDir];
  await writeFile(stage.review, drawing());
  assert.notEqual((await cli(pick)).code, 0);
  await rm(stage.review);
  assert.notEqual((await cli(pick)).code, 0);
  const resized = await run(...edit, "--path", "parts.0.size", "--value", "1.2");
  assert.equal(resized.rig.parts[0].size, 1.2);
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
  assert.equal(rig.provenance.calls.length, 8);
  const local = await run(...command, "--rig", file);
  assert.equal(local.spentUsd, 0);
  assert.deepEqual(local.rig, { ...moved.rig, height: 19 });
  const other = command.map((v) => (v === args.cycles ? '{"walk":"A slow shuffle."}' : v));
  const { plan } = await run(...other, "--rig", file, "--dry-run");
  const purposes = plan.perCall.map((c: { purpose: string }) => c.purpose);
  assert.ok(purposes.includes("restore writing if mirrored"));
  assert.ok(purposes.includes("joints") && !purposes.includes("sheet"), purposes.join());
  const project = target + "-project";
  await run("pick", "--candidate", "c1", "--run", local.runDir, "--target", project);
  const external = JSON.parse(await readFile(join(project, "rig.json"), "utf8"));
  assert.equal(external.provenance.digitalSourceType, DIGITAL_SOURCE_TYPES.generated);
  assert.equal(
    readDigitalSourceType(await readFile(join(project, "shut.png")), "image/png"),
    DIGITAL_SOURCE_TYPES.generated,
  );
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

test("a mixed puppet keeps the supplied picture's declaration and marks the painted ones", async () => {
  const { w, run, command } = await setup();
  const file = join(w.dir, "rig.json");
  const base = { pin: [0.5, 0.5], attach: [0, 0], rest: 0, far: false };
  const pose = { travels: false, moments: [{ angles: { bud: 0, stem: 0 }, height: 20 }] };
  await writeFile(
    file,
    JSON.stringify({
      images: { shut: "shut.png", wide: "wide.png", stem: "stem.png" },
      height: 18,
      parts: [
        { ...base, name: "bud", parent: null, pictures: ["shut", "wide"] },
        { ...base, name: "stem", parent: "bud", pictures: ["stem"] },
      ],
      cycles: { walk: pose, wave: pose },
    }),
  );
  await writeFile(
    join(w.dir, "stem.png"),
    embedDigitalSourceType(drawing(), "image/png", DIGITAL_SOURCE_TYPES.human),
  );
  const mixed = await run(...command, "--rig", file);
  const target = join(w.dir, "mixed");
  await run("pick", "--candidate", "c1", "--run", mixed.runDir, "--target", target);
  const source = async (key: string) =>
    readDigitalSourceType(await readFile(join(target, key + ".png")), "image/png");
  assert.equal(await source("stem"), DIGITAL_SOURCE_TYPES.human);
  assert.equal(await source("shut"), DIGITAL_SOURCE_TYPES.generated);
  assert.equal(
    JSON.parse(await readFile(join(target, "rig.json"), "utf8")).provenance.digitalSourceType,
    DIGITAL_SOURCE_TYPES.composite,
  );
});

test("reusing a picked rig preserves generation calls and enforces their grants", async () => {
  const { w, run, command } = await setup();
  const staged = await run(...command);
  const target = join(w.dir, "picked");
  await run("pick", "--candidate", "c1", "--run", staged.runDir, "--target", target);
  const file = join(target, "rig.json");
  const bundle = JSON.parse(await readFile(file, "utf8"));
  const imported = await run(...command, "--rig", file);
  assert.equal(imported.spentUsd, 0);
  const record = JSON.parse(await readFile(join(imported.runDir, "puppet.json"), "utf8"));
  assert.deepEqual(record.provenance.calls, bundle.provenance.calls);
  assert.deepEqual(record.provenance.outputGrant, bundle.provenance.outputGrant);
  const paint = bundle.provenance.calls.find(
    (c: { operation: string }) => c.operation === "puppet-paint",
  );
  paint.outputGrant = { ...paint.outputGrant, commercial: false, relabel: false };
  await writeFile(file, JSON.stringify(bundle));
  const restricted = await run(...command, "--rig", file);
  await run("puppet-edit", "--run", restricted.runDir, "--path", "height", "--value", "23");
  const pick = await cli([
    "pick",
    "--candidate",
    "c1",
    "--run",
    restricted.runDir,
    "--target",
    target + "-restricted",
  ]);
  assert.equal(pick.code, 7);
});

test("a supplied list keeps its descriptions and both failed sheets survive the refusal", async () => {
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
    13,
  );
  assert.equal(
    plan.plan.reviewRepaint.perCall.filter(
      (c: { operation: string }) => c.operation === "puppet-joints",
    ).length,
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

test("keyed sheets succeed without paying for a repaint", async (t) => {
  const { run, command } = await setup();
  writeSettings({
    routes: { "puppet-paint": { provider: "scripted", model: "keyed", estimatedCostUsd: 0.1 } },
  });
  const raster = decodePng(drawing());
  for (let i = 0; i < raster.data.length; i += 4)
    if (!raster.data[i + 3]) raster.data.set([0, 255, 0, 255], i);
  const paints = t.mock.method(ScriptedProvider.prototype, "generateImage", async () => ({
    requestId: "paint",
    images: [{ mediaType: "image/png", bytes: encodePng(raster) }],
  }));
  const stage = await run(...command);
  assert.equal(paints.mock.callCount(), 1);
  assert.equal(decodePng(await readFile(join(stage.runDir, "parts", "shut.png"))).width, 15);
});

test("malformed labels are read again without repainting", async (t) => {
  const { run, command } = await setup();
  const paints = t.mock.method(ScriptedProvider.prototype, "generateImage");
  const read = ScriptedProvider.prototype.analyzeImages;
  let labels = 0;
  t.mock.method(
    ScriptedProvider.prototype,
    "analyzeImages",
    async function (this: ScriptedProvider, request: Parameters<typeof read>[0]) {
      if (request.prompt.includes("labels") && !labels++) return { requestId: "broken", text: "{" };
      return read.call(this, request);
    },
  );
  assert.equal((await cli(command)).code, 2);
  await run(...command);
  assert.equal(labels, 2);
  assert.equal(paints.mock.callCount(), 1);
});

test("invalid joints use the correction allowance and retain the last valid rig", async (t) => {
  const { run, command } = await setup();
  const read = ScriptedProvider.prototype.analyzeImages;
  let joints = 0;
  t.mock.method(
    ScriptedProvider.prototype,
    "analyzeImages",
    async function (this: ScriptedProvider, request: Parameters<typeof read>[0]) {
      const result = await read.call(this, request);
      if (request.images[1]?.caption?.includes("pictures")) {
        if (++joints === 1) return { ...result, text: "{" };
        if (joints === 3) {
          const data = JSON.parse(result.text);
          data.change.cycles.walk = { travels: true };
          return { ...result, text: JSON.stringify(data) };
        }
      }
      return result;
    },
  );
  const stage = await run(...command);
  assert.equal(joints, 3);
  assert.equal(stage.rig.parts[0].rest, 0);
  assert.equal(stage.rig.cycles.walk.travels, false);
});

test("picked pictures retain the paint call and enforce its grant when re-jointed", async () => {
  const { w, run, command } = await setup();
  const staged = await run(...command);
  const dir = join(w.dir, "picked");
  await run("pick", "--candidate", "c1", "--run", staged.runDir, "--target", dir);
  const file = join(dir, "rig.json");
  const bundle = JSON.parse(await readFile(file, "utf8"));
  const paint = bundle.provenance.calls.find(
    (c: { operation: string }) => c.operation === "puppet-paint",
  );
  const list = join(w.dir, "parts.json");
  await writeFile(list, JSON.stringify(specs));
  const reuse = [...command, "--pictures", dir, "--parts", list];
  const first = await run(...reuse);
  const record = JSON.parse(await readFile(join(first.runDir, "puppet.json"), "utf8"));
  assert.deepEqual(
    record.provenance.calls.filter((c: { operation: string }) => c.operation === "puppet-paint"),
    [paint],
  );
  paint.outputGrant = { ...paint.outputGrant, commercial: false, relabel: false };
  await writeFile(file, JSON.stringify(bundle));
  const restricted = await run(...reuse);
  const pick = await cli([
    "pick",
    "--candidate",
    "c1",
    "--run",
    restricted.runDir,
    "--target",
    join(w.dir, "restricted"),
  ]);
  assert.equal(pick.code, 7);
});

test("staged pictures retain their paint grant on reuse", async () => {
  const { w, run, command } = await setup();
  const staged = await run(...command);
  const dir = join(staged.runDir, "parts");
  const file = join(dir, "rig.json");
  const path = join(staged.runDir, "puppet.json");
  const state = JSON.parse(await readFile(path, "utf8"));
  const first = await run(...command, "--rig", file);
  const record = JSON.parse(await readFile(join(first.runDir, "puppet.json"), "utf8"));
  assert.deepEqual(record.provenance.calls, state.provenance.calls);
  const paint = state.provenance.calls.find(
    (c: { operation: string }) => c.operation === "puppet-paint",
  );
  paint.outputGrant = { ...paint.outputGrant, commercial: false, relabel: false };
  await writeFile(path, JSON.stringify(state));
  const list = join(w.dir, "parts.json");
  await writeFile(list, JSON.stringify(specs));
  for (const args of [
    ["--rig", file],
    ["--pictures", dir, "--parts", list],
  ]) {
    const reused = await run(...command, ...args);
    const pick = await cli([
      "pick",
      "--candidate",
      "c1",
      "--run",
      reused.runDir,
      "--target",
      join(w.dir, "restricted"),
    ]);
    assert.equal(pick.code, 7);
  }
});

test("resuming joints replays a rejected reading and its paid correction", async (t) => {
  const { run, command } = await setup();
  const read = ScriptedProvider.prototype.analyzeImages;
  let joints = 0;
  t.mock.method(
    ScriptedProvider.prototype,
    "analyzeImages",
    async function (this: ScriptedProvider, request: Parameters<typeof read>[0]) {
      const result = await read.call(this, request);
      if (request.images[1]?.caption?.includes("pictures")) {
        if (++joints === 1) return { ...result, text: "{" };
        if (joints === 3) throw new Error("interrupted");
      }
      return result;
    },
  );
  assert.notEqual((await cli(command)).code, 0);
  assert.equal(joints, 3);
  const stage = await run(...command);
  assert.equal(joints, 4);
  assert.equal(stage.rig.parts[0].rest, 15);
});

test("after three truncated joint readings only the final one is bought again", async (t) => {
  const { run, command } = await setup();
  const read = ScriptedProvider.prototype.analyzeImages;
  let joints = 0;
  t.mock.method(
    ScriptedProvider.prototype,
    "analyzeImages",
    async function (this: ScriptedProvider, request: Parameters<typeof read>[0]) {
      const result = await read.call(this, request);
      if (request.images[1]?.caption?.includes("pictures") && ++joints <= 3)
        return { ...result, finishReason: "length" };
      return result;
    },
  );
  assert.notEqual((await cli(command)).code, 0);
  assert.equal(joints, 3);
  await run(...command);
  assert.equal(joints, 4);
});

test("painted components need one half-opaque pixel and keep their faint edges", () => {
  const sheet = createRaster(11, 1);
  const alpha = [128, 0, 127, 0, 6, 0, 127, 255, 7, 0, 100];
  alpha.forEach((value, i) => {
    sheet.data[4 * i + 3] = value;
  });
  const cuts = shapes(sheet);
  assert.deepEqual(
    cuts.map(({ x, image }) => [x, image.width]),
    [
      [0, 1],
      [6, 3],
    ],
  );
  const result = combine(cuts);
  assert.deepEqual(
    Array.from(result.data.filter((_, i) => i % 4 === 3)),
    [128, 0, 0, 0, 0, 0, 127, 255, 7],
  );
});

test("a clean assembly stops after one correction reading", async (t) => {
  const { run, command } = await setup();
  const read = ScriptedProvider.prototype.analyzeImages;
  let reviews = 0;
  t.mock.method(
    ScriptedProvider.prototype,
    "analyzeImages",
    async function (this: ScriptedProvider, request: Parameters<typeof read>[0]) {
      const result = await read.call(this, request);
      if (!(request.responseSchema?.["required"] as string[] | undefined)?.includes("change"))
        return result;
      reviews++;
      return { ...result, text: JSON.stringify({ faults: [], change: {} }) };
    },
  );
  const stage = await run(...command);
  assert.equal(reviews, 1);
  assert.equal(stage.rig.parts[0].rest, 0);
  assert.deepEqual(stage.warnings, ["look"]);
});

test("the forecast cap covers a repaint and two rejected placements", async (t) => {
  const { run, command } = await setup();
  const { plan } = await run(...command, "--dry-run");
  const read = ScriptedProvider.prototype.analyzeImages;
  let labels = 0;
  let placements = 0;
  t.mock.method(
    ScriptedProvider.prototype,
    "analyzeImages",
    async function (this: ScriptedProvider, request: Parameters<typeof read>[0]) {
      if (request.images.length === 2 && !request.images[1]?.caption?.includes("original")) {
        if (request.prompt.includes("labels")) {
          if (++labels === 1)
            return read.call(this, { ...request, prompt: "joined-fixture labels" });
        } else if (++placements <= 2) return { requestId: "bad", text: "{" };
      }
      return read.call(this, request);
    },
  );
  await run(...command, "--cap", String(plan.estimateUsd));
  assert.deepEqual([labels, placements], [2, 3]);
});

test("compatible vision relaxes strict output only for sparse corrections", async (t) => {
  const { run, command } = await setup();
  const { provider } = createProvider(
    "chat",
    { adapter: "openai-compatible", baseURL: "http://127.0.0.1:8080/v1", free: true },
    { env: {} },
  );
  const strict: boolean[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    const { response_format } = JSON.parse(String(init.body));
    assert.equal(response_format.type, "json_schema");
    strict.push(response_format.json_schema.strict);
    return Response.json({
      id: "chatcmpl-1",
      created: 0,
      model: "local",
      choices: [{ index: 0, message: { role: "assistant", content: "{}" }, finish_reason: "stop" }],
    });
  });
  const read = ScriptedProvider.prototype.analyzeImages;
  t.mock.method(
    ScriptedProvider.prototype,
    "analyzeImages",
    async function (this: ScriptedProvider, request: Parameters<typeof read>[0]) {
      if (request.images[1]?.caption?.includes("pictures"))
        await provider.analyzeImages({ ...request, model: "local" });
      return read.call(this, request);
    },
  );
  await run(...command);
  assert.deepEqual(strict, [true, false, false]);
});

test("the cap includes the potential far picture before planning", async (t) => {
  const { command, run } = await setup();
  const args = [...command, "--json"];
  const readings = t.mock.method(ScriptedProvider.prototype, "analyzeImages");
  const { plan: forecast } = await run(...command, "--dry-run");
  assert.equal(forecast.farPicturesPerFigure, "all");
  const extra = forecast.perAdditionalRepair.reduce(
    (sum: number, c: { estimatedCostUsd: number }) => sum + c.estimatedCostUsd,
    0,
  );
  assert.ok(extra > 0);
  assert.equal((await cli([...args, "--cap", String(forecast.estimateUsd - extra)])).code, 3);
  assert.equal(readings.mock.callCount(), 0);
  const pairs = plan(["hand", "shoe"].map((name) => ({ name, pictures: { [name]: name } })));
  for (const part of pairs.parts)
    Object.assign(part, {
      side: "near",
      comparison: { appearance: "different", outer: "mark", inner: "plain" },
    });
  readings.mock.mockImplementation(async () => ({
    requestId: "plan",
    text: JSON.stringify(pairs),
  }));
  const sheets = t.mock.method(ScriptedProvider.prototype, "generateImage", async () =>
    assert.fail(),
  );
  await cli([...args, "--cap", String(forecast.estimateUsd)]);
  assert.equal(sheets.mock.callCount(), 1);
  const prompt = sheets.mock.calls[0]!.arguments[0]!.prompt;
  for (const part of pairs.parts) assert.ok(prompt.includes("far_" + part.name));
});
