import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { scriptIdentity } from "../../src/approvals.ts";
import { BLOCK } from "../../src/gitlfs.ts";
import { encodePng } from "../../src/image/raster.ts";
import { parseCard } from "../../src/library/card.ts";
import { DIGITAL_SOURCE_TYPES as types, readDigitalSourceType } from "../../src/metadata.ts";
import { sampleProfile } from "../../src/testing/index.ts";
import { sourceProject } from "../fixtures/source-project.ts";
import { flat, script, walkStrip } from "../fixtures/request-change.ts";

const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));
const mark = async (path: string) => readDigitalSourceType(await readFile(path), "image/png");

async function stage(t: TestContext, mode: string, type = "digitalCreation") {
  const project = sourceProject();
  t.after(() => project.close());
  const file = (name: string) => join(project.dir, name);
  const cli = async (...args: string[]) => {
    const result = await project.cli([...args, "--json"]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    return result.json!;
  };
  const strip = mode === "frame";
  const provider = await script(project.dir, { mask: mode !== "whole", inset: true });
  const { hash, kind, argv } = scriptIdentity(provider.path);
  project.writeSettings({ commands: { approved: [{ hash, kind, argv }] } });
  await writeFile(file(".gitattributes"), BLOCK);
  const frames = { width: 32, height: 32, durationMs: 100 };
  await writeFile(
    file("profile.json"),
    JSON.stringify(sampleProfile({ frames: { ...frames, maxEdge: 256 } })),
  );
  await writeFile(
    file("spec.json"),
    JSON.stringify({
      assetId: "leaf",
      ...(strip
        ? { kind: "sprite-strip", animationFamily: "walk", frames: { ...frames, count: 4 } }
        : { kind: "still" }),
    }),
  );
  await writeFile(file("leaf.png"), encodePng(strip ? walkStrip() : flat(32, 32)));
  const runs = ["--runs", file("runs")];
  const inputs = ["--spec", "spec.json", "--profile", "profile.json", ...runs];
  const source = await cli(
    "stage-source",
    "--source",
    "leaf.png",
    "--digital-source-type",
    type,
    ...inputs,
  );
  const run = String(source["runDir"]);
  const edit = [...runs, "--provider-script", provider.path];
  const pick = (dir: string) =>
    cli("pick", "--run", dir, "--candidate", "c1", "--target", project.dir);
  const vary = async (...options: string[]) => {
    const result = await cli("vary", "--run", run, "--candidate", "c1", ...edit, ...options);
    return String(result["runDir"]);
  };
  const change = async () => {
    const picked = await pick(run);
    const review = (picked["library"] as { files: string[] }).files.find((path) =>
      path.endsWith(".review.json"),
    );
    assert.ok(review);
    const region = "0,0,16,16" + (strip ? " frame 3" : "") + " : paint red";
    const args = ["request-change", review, "--region", region, "--candidates", "1"];
    const result = await cli(...args, ...edit);
    assert.equal(result["job"], strip ? "fix-frame" : mode === "whole" ? "edit" : "masked-edit");
    return String(result["runDir"]);
  };
  return { run, file, pick, vary, change };
}

async function checkOutput(dir: string, id: string, expected: string) {
  assert.equal(await mark(join(dir, id + ".png")), expected);
  assert.equal((await json(join(dir, id + ".provenance.json"))).digitalSourceType, expected);
}

for (const [name, type, expected] of [
  ["variation", "digitalCreation", types.composite],
  ["generated", "trainedAlgorithmicMedia", types.generated],
  ["composite", "compositeWithTrainedAlgorithmicMedia", types.composite],
] as const)
  test(name, async (t) => {
    const { vary } = await stage(t, name, type);
    await checkOutput(await vary("--count", "1"), "v1", expected);
  });

test("weather preserves a fully model-made source", async (t) => {
  const { file, pick, run, vary } = await stage(t, "weather", "trainedAlgorithmicMedia");
  await pick(run);
  const versions = [{ name: "rain", description: "light rain" }];
  await writeFile(
    file("set.json"),
    JSON.stringify({ source: "assets/leaf.md", words: [], versions }),
  );
  const dir = await vary("--versions", "set.json");
  const report = await json(join(dir, "versions.json"));
  const version = report.results[0].runDir;
  assert.equal(await mark(join(version, "c1.png")), types.generated);
  assert.equal(
    (await json(join(version, "run.json"))).candidates[0].provenance.digitalSourceType,
    types.generated,
  );
});

for (const value of ["undeclared", undefined])
  test(`boundaries for legacy inputs with type ${value}`, async (t) => {
    const { run, vary } = await stage(t, "legacy");
    const path = join(run, "run.json");
    const record = await json(path);
    const source = record.candidates[0].provenance;
    delete source.sourceDeclaration;
    source.digitalSourceType = value;
    await writeFile(path, JSON.stringify(record));
    await checkOutput(await vary("--count", "1"), "v1", types.composite);
  });

for (const mode of ["masked", "whole", "frame"])
  test(mode, async (t) => {
    const { change, pick, file } = await stage(t, mode);
    const dir = await change();
    await checkOutput(dir, "c1", types.composite);
    assert.equal(
      (await json(join(dir, "run.json"))).candidates[0].provenance.digitalSourceType,
      types.composite,
    );
    if (mode === "frame") return;
    await pick(dir);
    assert.equal(await mark(file("assets/leaf.png")), types.composite);
  });

test("credits and card classify the edited version", async (t) => {
  const { change, pick, file } = await stage(t, "masked");
  const dir = await change();
  const path = file("assets/leaf.md");
  const origin = async () => parseCard(await readFile(path, "utf8"), path).data["origin"];
  assert.equal(((await origin()) as { kind: string }).kind, "human-made");
  await pick(dir);
  assert.equal(((await origin()) as { kind: string }).kind, "ai-generated");
  const report = await json(file("assets/credits.report.json"));
  assert.equal(report.assets[0].origin, "generated");
  assert.equal(report.assets[0].sourceType, "compositeWithTrainedAlgorithmicMedia");
});
