import "../fixtures/env.ts";
import { cli as runCli } from "../../src/testing/cli.ts";
import { inProject } from "../fixtures/request-change.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { scriptIdentity } from "../../src/approvals.ts";
import { BLOCK } from "../../src/gitlfs.ts";
import {
  createRaster,
  decodeImage,
  encodePng,
  getPixel,
  setPixel,
} from "../../src/image/raster.ts";
import { sampleProfile, tempProject } from "../../src/testing/index.ts";

async function setup(
  t: TestContext,
  options: {
    compare?: { provider: string; model: string; estimatedCostUsd: number };
    nested?: boolean;
    origin?: unknown;
    paid?: boolean;
    crash?: boolean;
    verdict?:
      | "shift"
      | "words"
      | "invalid"
      | "error"
      | "resize"
      | "busy"
      | "stopped"
      | "quota"
      | "budget";
  } = {},
) {
  const project = tempProject();
  t.after(() => project.close());
  const file = (name: string) => join(project.dir, name);
  const json = async (name: string) => JSON.parse(await readFile(file(name), "utf8"));
  const write = async (name: string, value: unknown) =>
    writeFile(file(name), JSON.stringify(value, null, 2).replaceAll("\n", "\r\n"));
  const cli = async (...args: string[]) => {
    const result = await inProject(project.dir, () => runCli([...args, "--json"]));
    assert.equal(result.code, 0, result.stdout + result.stderr);
    return JSON.parse(result.stdout) as Record<string, unknown>;
  };
  await writeFile(file(".gitattributes"), BLOCK);
  const profile = sampleProfile();
  if (options.nested) {
    profile.library = { root: "assets" };
    profile.layout.media = "assets/scenes/{{spec.assetId}}.{{output.extension}}";
  }
  await write("profile.json", profile);
  if (options.origin) await write("origin.json", options.origin);
  await write("scene.json", { kind: "still", assetId: "scene" });
  const source = createRaster(8, 8);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++)
      setPixel(source, x, y, x < 4 ? [200, 200, 200, 255] : [20, 20, 20, 255]);
  await writeFile(file("source.png"), encodePng(source));
  const script = file("edit.mjs");
  await writeFile(
    script,
    `
import {PNG} from ${JSON.stringify(import.meta.resolve("pngjs"))};
import {appendFileSync,existsSync} from "node:fs";
import {ProviderQuotaError} from ${JSON.stringify(new URL("../../src/gateway/failure.ts", import.meta.url).href)};
import {BudgetExceededError} from ${JSON.stringify(new URL("../../src/budget.ts", import.meta.url).href)};
import {ProviderError,JobStoppedError} from ${JSON.stringify(new URL("../../src/errors.ts", import.meta.url).href)};
import {decodeImage,encodePng,createRaster} from ${JSON.stringify(new URL("../../src/image/raster.ts", import.meta.url).href)};
export default {
paid:${!!options.paid},
promptPolicy:()=>{appendFileSync("policy","called");return {answer:{type:"boolean",probability:0}}},
vision:({images},index)=>{
 const [source,finished]=images.map(i=>decodeImage(i.bytes));
 const mode=existsSync("recovered")?undefined:${JSON.stringify(options.verdict)};
 if(mode==="busy" && index===0) throw new ProviderError("busy",{status:429,retryAfterMs:0});
 if(mode==="stopped") throw new JobStoppedError("cancelled");
 if(mode==="quota") throw new ProviderQuotaError("out of credit",402);
 if(mode==="budget") throw new BudgetExceededError(0.68,0.68,0.01,"vision");
 if(mode==="error") throw Error("comparison unavailable");
 if(mode==="invalid") return {text:"{}"};
 if(images.length!==2 || source.data[0]!==200 || finished.data[36]!==200 || finished.width!==8 || finished.height!==8) throw Error("wrong comparison inputs");
 return {text:JSON.stringify({shifted:mode==="shift",wordsMatch:mode!=="words",changes:finished.data[0]===10?["gate vanished"]:[]})};
},
image:({prompt,references})=>{
 const source=decodeImage(references[0].bytes);
 const palette=references[1] && decodeImage(references[1].bytes);
 appendFileSync("edits",JSON.stringify([prompt,palette?.data[0]])+"\\n");
 if(${options.verdict === "resize"}) return {images:[{bytes:encodePng(createRaster(51,50)),mediaType:"image/png"}]};
 const out=prompt.includes("snow")?createRaster(7,8):createRaster(8,8);
 for(let i=0;i<out.data.length;i++) out.data[i]=i%4===3?255:source.data[prompt.includes("rain")&&!palette?i^16:i]/(palette?4:prompt.includes("moonlight")?5:2);
 if(${!!options.crash}) PNG.sync.read=function versionDecoder(){throw new RangeError()};
 return {images:[{bytes:encodePng(out),mediaType:"image/png"}]};
}};`,
  );
  const { hash, kind, argv } = scriptIdentity(script);
  project.writeSettings({
    ...(options.compare && { routes: { compare: options.compare } }),
    commands: { approved: [{ hash, kind, argv }] },
  });
  const runs = ["--runs", file("runs")];
  const staged = await cli(
    "stage-source",
    "--source",
    "source.png",
    "--digital-source-type",
    "digitalCreation",
    ...(options.origin ? ["--origin", "origin.json"] : []),
    "--spec",
    "scene.json",
    "--profile",
    "profile.json",
    ...runs,
  );
  const pick = ["--run", String(staged["runDir"]), "--candidate", "c1"];
  await cli("pick", ...pick, "--target", project.dir);
  const versions = [
    { name: "dim", description: "dim twilight" },
    { name: "dark", description: "moonlight" },
    { name: "wet", description: "rain" },
    { name: "cold", description: "snow" },
  ];
  await write("set.json", {
    source: options.nested ? "assets/scenes/scene.md" : "assets/scene.md",
    words: [{ x: 1, y: 1, width: 2, height: 1 }],
    versions,
  });
  const vary = ["vary", ...pick, ...runs, "--versions", "set.json", "--provider-script", script];
  return { project, cli, file, json, write, vary, source, versions };
}

test("weather palette includes restored lettering and newly dimmed colours", async (t) => {
  const { cli, vary, json, write } = await setup(t);
  const path = join("runs", basename(vary[vary.indexOf("--run") + 1]!), "run.json");
  const run = await json(path);
  run.candidates[0].fields.palette = ["#c8c8c8", "#141414"];
  run.candidates[0].allowedPalette = ["#0A0A0A", "#C8C8C8", "#141414", "#646464"];
  await write(path, run);
  const set = await cli(...vary, "--only", "dim");
  const [dim] = set["results"] as { runDir: string }[];
  const result = JSON.parse(await readFile(join(dim!.runDir, "run.json"), "utf8"));
  assert.deepEqual(result.candidates[0].fields.palette, ["#0a0a0a", "#c8c8c8", "#646464"]);
});

test("weather links nested review paths", async (t) => {
  const { cli, vary, project, json } = await setup(t, { nested: true });
  const set = await cli(...vary, "--only", "dim");
  await cli("pick", "--batch", String(set["pickFile"]));
  await cli("library", "relations", "--target", project.dir, "--profile", "profile.json");
  assert.equal(
    (await json("assets/scenes/scene-dim.review.json"))["ag:versions"][0].lineage[0].asset,
    "scenes/scene",
  );
});

test("a version flagged for its layout is kept for a person and can be picked on its own", async (t) => {
  const { cli, vary, project, file } = await setup(t);
  const set = await cli(...vary, "--only", "wet");
  assert.equal(set["pickFile"], undefined);
  const [wet] = set["results"] as { runDir: string; review: string }[];
  assert.equal(wet!.review, "layout");
  const run = JSON.parse(await readFile(join(wet!.runDir, "run.json"), "utf8"));
  const [reason] = run.candidates[0].reasons;
  assert.equal(reason.source, "vision");
  assert.ok(reason.reason.includes("gate vanished"));
  assert.deepEqual((await jsonReport(set)).results[0].comparison.changes, ["gate vanished"]);
  await cli("pick", "--run", wet!.runDir, "--candidate", "c1", "--target", project.dir);
  assert.ok(await readFile(file("assets/scene-wet.png")));
});

test("weather keeps supplier terms", async (t) => {
  const origin = {
    kind: "third-party",
    source: "https://example.test/scene",
    evidence: "Synthetic licence",
    terms: {
      commercial: "yes",
      modification: "yes",
      reference: "no",
      redistribution: "no",
      wording: "No references or redistribution.",
    },
  };
  const { cli, vary, json } = await setup(t, { origin });
  const set = await cli(...vary, "--only", "dim");
  const report = await json(join("runs", basename(String(set["runDir"])), "versions.json"));
  const run = JSON.parse(await readFile(join(report.results[0].runDir, "run.json"), "utf8"));
  assert.deepEqual(run.candidates[0].provenance.origin, origin);
  assert.equal(run.candidates[0].provenance.promptPolicy.probability, 0);
});

test("weather checks project limits before prompt policy", async (t) => {
  const { project, vary, write, file } = await setup(t, { paid: true });
  await write("profile.json", sampleProfile({ spend: { projectLimitUsd: 0.000001 } }));
  const result = await inProject(project.dir, () => runCli([...vary, "--json"]));
  assert.equal(result.code, 3, result.stdout + result.stderr);
  await assert.rejects(readFile(file("policy")), { code: "ENOENT" });
});

test("vary screens a picked weather set, hands off protected lettering and retries only the moved scene", async (t) => {
  const { cli, file, json, vary, source, versions } = await setup(t);
  const set = await cli(...vary);
  const report = await json(join("runs", basename(String(set["runDir"])), "versions.json"));
  assert.deepEqual(
    report.results.map((r: { name: string; failed?: string; review?: string }) => [
      r.name,
      r.failed ?? r.review,
    ]),
    [
      ["dim", undefined],
      ["dark", undefined],
      ["wet", "layout"],
      ["cold", "size"],
    ],
  );
  const batch = await json(join("runs", basename(String(set["runDir"])), "pick.json"));
  assert.deepEqual(
    batch.map((b: { run: string }) => b.run),
    report.results.slice(0, 2).map((r: { runDir: string }) => r.runDir),
  );
  await cli("pick", "--batch", String(set["pickFile"]));
  const dim = decodeImage(await readFile(file("assets/scene-dim.png")));
  assert.deepEqual(getPixel(dim, 1, 1), getPixel(source, 1, 1));
  assert.deepEqual(getPixel(dim, 2, 1), getPixel(source, 2, 1));
  assert.deepEqual(getPixel(dim, 3, 1), [100, 100, 100, 255]);
  const provenance = await json("assets/scene-dim.png.provenance.json");
  assert.deepEqual(
    provenance.weatherSet.versions,
    versions.map((v) => ({ ...v, asset: "scene-" + v.name })),
  );
  const dark = await json("assets/scene-dark.png.provenance.json");
  assert.deepEqual(dark.weatherSet.versions, provenance.weatherSet.versions);
  assert.equal(dark.weatherSet.name, "dark");
  const original = (await json("assets/scene.review.json"))["ag:versions"][0];
  const link = { relation: "variant-of", asset: "scene", sha256: original.sha256 };
  assert.deepEqual((await json("assets/scene-dim.review.json"))["ag:versions"][0].lineage, [link]);
  const retry = await cli(...vary, "--only", "wet", "--palette", "assets/scene-dim.png");
  await cli("pick", "--batch", String(retry["pickFile"]));
  assert.deepEqual((await json("assets/scene-wet.review.json"))["ag:versions"][0].lineage, [link]);
  const wet = decodeImage(await readFile(file("assets/scene-wet.png")));
  assert.deepEqual(getPixel(wet, 1, 1), getPixel(source, 1, 1));
  assert.deepEqual(getPixel(wet, 3, 1), [50, 50, 50, 255]);
  const edits = (await readFile(file("edits"), "utf8"))
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    edits.map(([prompt, pixel]) => [prompt.split("\n").at(-1), pixel]),
    [
      ["dim twilight", null],
      ["moonlight", null],
      ["rain", null],
      ["snow", null],
      ["rain", 100],
    ],
  );
});

test("weather resumes a crashed version without another edit", async (t) => {
  const { project, vary, file, cli } = await setup(t, { paid: true, crash: true });
  const args = [...vary, "--only", "dim"];
  // The crashing provider replaces PNG.sync.read for the life of its process.
  const result = await project.cli([...args, "--json"]);
  const doc = JSON.parse(result.stdout);
  assert.equal(doc.error?.code, "candidate_error", result.stdout);
  assert.match(await readFile(join(doc.runDir, doc.crashes[0].file), "utf8"), /versionDecoder/);
  await cli(...args);
  assert.equal((await readFile(file("edits"), "utf8")).trim().split("\n").length, 1);
});

async function jsonReport(set: Record<string, unknown>) {
  return JSON.parse(await readFile(join(String(set["runDir"]), "versions.json"), "utf8"));
}

for (const verdict of ["shift", "words", "invalid", "error", "quota", "budget"] as const)
  test(`weather holds back a finished edit on ${verdict}`, async (t) => {
    const { cli, vary, file, write } = await setup(t, { verdict, paid: true });
    const set = await cli(...vary, "--only", "dim");
    const [result] = (await jsonReport(set)).results;
    assert.equal(set["pickFile"], undefined);
    assert.ok(await readFile(join(result.runDir, "c1.png")));
    if (verdict === "shift" || verdict === "words") {
      assert.equal(result.review, "layout");
      assert.equal(result.comparison.shifted, verdict === "shift");
      assert.equal(result.comparison.wordsMatch, verdict !== "words");
    } else {
      assert.equal(result.review, "not compared");
      assert.equal(result.comparison, null);
      await write("recovered", true);
      assert.ok((await cli(...vary, "--only", "dim"))["pickFile"]);
      assert.equal((await readFile(file("edits"), "utf8")).trim().split("\n").length, 1);
    }
  });

test("weather retries a rate limited comparison within the same request", async (t) => {
  const { cli, vary } = await setup(t, { verdict: "busy", paid: true });
  assert.ok((await cli(...vary, "--only", "dim"))["pickFile"]);
});

test("weather propagates a stopped comparison and resumes without another edit", async (t) => {
  const { project, cli, vary, file, write } = await setup(t, { verdict: "stopped", paid: true });
  const args = [...vary, "--only", "dim"];
  const result = await inProject(project.dir, () => runCli([...args, "--json"]));
  assert.equal(JSON.parse(result.stdout).error?.code, "provider_error");
  await write("recovered", true);
  assert.ok((await cli(...args))["pickFile"]);
  assert.equal((await readFile(file("edits"), "utf8")).trim().split("\n").length, 1);
});

test("weather scales a matching ratio before restoring words and comparing both pictures", async (t) => {
  const { cli, vary } = await setup(t, { verdict: "resize" });
  const set = await cli(...vary, "--only", "dim");
  const [result] = (await jsonReport(set)).results;
  assert.ok(set["pickFile"]);
  assert.deepEqual(result.comparison, { shifted: false, changes: [], wordsMatch: true });
  const preview = decodeImage(await readFile(result.preview));
  assert.deepEqual([preview.width, preview.height], [16, 8]);
  assert.deepEqual(getPixel(preview, 1, 1), getPixel(preview, 9, 1));
  assert.equal(getPixel(preview, 8, 0)[3], 0);
});

test("weather forecasts a comparison for each selected name", async (t) => {
  const { cli, vary } = await setup(t);
  for (const [args, count] of [
    [[], 4],
    [["--only", "dim"], 1],
  ] as const) {
    const dry = await cli(...vary, ...args, "--dry-run");
    const jobs = dry["jobs"] as {
      model: string;
      operation: string;
      count: number;
      estimatedCostUsd: number;
    }[];
    assert.equal(
      dry["forecastUsd"],
      jobs.reduce((sum, job) => sum + job.count * job.estimatedCostUsd, 0),
    );
    const comparison = jobs.find((j) => j.operation === "compare");
    assert.equal(comparison?.count, count);
    assert.equal(comparison?.model, "anthropic/claude-opus-5.6");
    assert.equal(comparison?.estimatedCostUsd, 0.02);
  }
});

test("weather uses the configured compare route for the finished version", async (t) => {
  const compare = { provider: "scripted", model: "scene-judge", estimatedCostUsd: 0.03 };
  const { cli, vary } = await setup(t, { compare });
  const set = await cli(...vary, "--only", "dim");
  const [dim] = (await jsonReport(set)).results;
  const run = JSON.parse(await readFile(join(dim.runDir, "run.json"), "utf8"));
  const calls = run.candidates[0].provenance.calls;
  assert.deepEqual(
    calls.map((c: { operation: string }) => c.operation),
    ["edit", "compare"],
  );
  assert.equal(calls[1].model, compare.model);
});
