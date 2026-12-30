import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { BLOCK } from "../../src/gitlfs.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { PROFILE_PRESETS } from "../../src/init.ts";
import { samplePng, sampleProfile } from "../../src/testing/index.ts";
import { sourceProject } from "../fixtures/source-project.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";
import { toneWav } from "../fixtures/wav.ts";

type Pick = { run: string; candidate: string; target: string };

function setup(t: TestContext) {
  const project = sourceProject();
  t.after(() => project.close());
  const target = project.dir;
  const at = (name: string) => join(target, name);
  function save(name: string, data: unknown) {
    const path = at(name);
    writeFileSync(path, data instanceof Uint8Array ? data : JSON.stringify(data));
    return path;
  }
  writeFileSync(at(".gitattributes"), BLOCK);
  const profile = save("profile.json", sampleProfile());
  const runs = at("runs");
  const entries = ["lamp", "crate"].map((assetId) => ({
    source: save(assetId + ".png", samplePng()),
    spec: { kind: "still", assetId },
  }));
  const shared = ["--profile", profile, "--runs", runs, "--json"];
  const stage = (list: unknown) =>
    project.cli([
      ...["stage-source", "--batch", save("list.json", list), ...shared],
      ...["--target", target, "--digital-source-type", "digitalCreation"],
    ]);
  async function ready(list: unknown = entries) {
    const r = await stage(list);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return r.json!["entries"] as Pick[];
  }
  return { project, target, profile, runs, entries, shared, stage, ready, save };
}

test("batch1 stages a still, grid, sound and model with shared settings and inline and file specs", async (t) => {
  const { entries, ready, save } = setup(t);
  const model = PROFILE_PRESETS["model-3d"]!();
  Object.assign(model.model3d!, { turntable: { sizePx: 64 } });
  const audio = sampleProfile({
    audio: {
      loudness: { target: -23, tolerance: 1, truePeakCeiling: -1, encoderHeadroom: 1 },
      delivery: { formats: ["wav"] },
    },
  });
  const list = await ready([
    { ...entries[0], origin: { kind: "human-made", evidence: "my sketch" } },
    {
      source: entries[1]!.source,
      spec: save("grid.json", {
        kind: "sprite-strip",
        assetId: "fox",
        animationFamily: "idle",
        frames: { width: 4, height: 8, count: 2 },
      }),
    },
    {
      source: save("tone.wav", toneWav({ length: 26460 })),
      profile: save("audio.json", audio),
      spec: { kind: "sfx", assetId: "tone", brief: "a tone", maxDurationS: 2 },
    },
    {
      source: save(
        "box.glb",
        syntheticCharacter({
          joints: 1,
          clips: [{ name: "open", durationS: 1.5, loopClosed: false }],
        }),
      ),
      profile: save("model.json", model),
      spec: { kind: "character-3d", assetId: "box", gait: "biped", heightM: 2, clips: ["open"] },
    },
  ]);
  const runs = list.map(({ run }) => JSON.parse(readFileSync(join(run, "run.json"), "utf8")));
  assert.deepEqual(
    runs.map((r) => r.spec.kind),
    ["still", "sprite-strip", "sfx", "character-3d"],
  );
  assert.equal(runs[0].candidates[0].provenance.origin.evidence, "my sketch");
});

test("batch2 reports every bad index and reason without staging earlier valid files", async (t) => {
  const { runs, stage, entries, save } = setup(t);
  const r = await stage([
    entries[0],
    { ...entries[1], source: save("broken.png", new Uint8Array(5)) },
    { ...entries[1], origin: { kind: "unknown" } },
    { ...entries[1], digitalSourceType: "unknown" },
    { ...entries[1], spec: { ...entries[1]!.spec, facing: "invalid" } },
  ]);
  assert.equal(r.code, 2);
  const errors = r.json!["errors"] as { index: number; reason: string }[];
  assert.deepEqual(
    errors.map((e) => e.index),
    [2, 3, 4, 5],
  );
  for (const e of errors) assert.ok(e.reason.length);
  assert.equal(existsSync(runs), false);
});

test("missing target prevents staging the whole batch", async (t) => {
  const { project, entries, shared, runs, save, target } = setup(t);
  const file = save("list.json", [{ ...entries[0], target }, entries[1]]);
  const r = await project.cli([
    ...["stage-source", "--batch", file, ...shared],
    "--digital-source-type",
    "digitalCreation",
  ]);
  assert.equal(r.code, 2);
  assert.equal(existsSync(runs), false);
});

test("batch3 the returned entries go straight to one pick confirmation", async (t) => {
  const { project, ready, save, target } = setup(t);
  const list = await ready();
  const file = save("pick.json", list);
  project.writeSettings({}, { attended: true });
  let asks = 0;
  const r = await project.run(
    "pick --batch",
    { file },
    {
      confirm: () => {
        asks++;
        return true;
      },
    },
  );
  assert.equal(r.exitCode, 0, r.human);
  assert.equal(asks, 1);
  const records = () => list.map(({ run }) => readFileSync(join(run, "run.json"), "utf8"));
  const picked = records();
  assert.deepEqual(await ready(), list);
  assert.deepEqual(records(), picked);
  for (const name of ["lamp", "crate"])
    assert.ok(existsSync(join(target, "assets", name + ".png")));
});

test("batch4 a single unmarked file without a declaration is refused before staging", async (t) => {
  const { project, entries, shared, runs, save } = setup(t);
  const { source, spec } = entries[0]!;
  const args = ["stage-source", "--source", source, "--spec", save("spec.json", spec), ...shared];
  for (const flags of [[], ["--digital-source-type", "algorithmicMedia"]]) {
    const r = await project.cli([...args, ...flags]);
    assert.equal(r.code, 2);
    assert.equal((r.json!["error"] as { code: string }).code, "invalid_input");
    assert.equal(existsSync(runs), false);
  }
});

test("batch5 replay leaves both runs untouched and replaces only a changed source", async (t) => {
  const { ready, entries } = setup(t);
  const list = await ready();
  const paths = list.map((e) => join(e.run, "run.json"));
  for (const path of paths) utimesSync(path, 1, 1);
  assert.deepEqual(await ready(), list);
  const image = createRaster(8, 8);
  setPixel(image, 2, 3, [255, 0, 0, 255]);
  writeFileSync(entries[1]!.source, encodePng(image));
  const next = await ready();
  assert.deepEqual(next[0], list[0]);
  assert.notEqual(next[1]!.run, list[1]!.run);
  assert.deepEqual(
    paths.map((path) => statSync(path).mtimeMs),
    [1000, 1000],
  );
});

test("batch6 stage_source accepts the same entries through MCP", async (t) => {
  const { target, entries, profile, runs, ready } = setup(t);
  const client = new Client({ name: "test", version: "1" });
  await connectMcp(client, { target });
  t.after(() => client.close());
  const invalid = [{ source: entries[0]!.source }, { ...entries[1], origin: { kind: "unknown" } }];
  const bad = await client.callTool({
    name: "stage_source",
    arguments: { entries: invalid, profile, runs, target, digitalSourceType: "digitalCreation" },
  });
  const { errors } = bad.structuredContent as { errors: { index: number; reason: string }[] };
  assert.deepEqual(
    errors.map((e) => e.index),
    [1, 2],
  );
  for (const e of errors) assert.ok(e.reason.length);
  assert.equal(existsSync(runs), false);
  const r = await client.callTool({
    name: "stage_source",
    arguments: { entries, profile, runs, target, digitalSourceType: "digitalCreation" },
  });
  assert.ok(!r.isError, JSON.stringify(r.content));
  const list = (r.structuredContent as { entries: Pick[] }).entries;
  assert.equal(list.length, 2);
  for (const e of list) assert.ok(existsSync(join(e.run, "run.json")));
  assert.deepEqual(list, await ready());
});

test("stage-source refuses unchecked painted words before staging", async (t) => {
  const { project, entries, shared, runs, save } = setup(t);
  const { source, spec } = entries[0]!;
  const file = save("spec.json", { ...spec, paintedWords: ["OPEN"] });
  const r = await project.cli([
    "stage-source",
    "--source",
    source,
    "--spec",
    file,
    ...shared,
    "--digital-source-type",
    "digitalCreation",
  ]);
  assert.equal((r.json?.["error"] as { code: string } | undefined)?.code, "invalid_input");
  assert.equal(existsSync(runs), false);
});
