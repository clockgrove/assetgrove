import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { scriptIdentity } from "../../src/approvals.ts";
import { BLOCK } from "../../src/gitlfs.ts";
import { encodePng } from "../../src/image/raster.ts";
import { parseCard } from "../../src/library/card.ts";
import {
  DIGITAL_SOURCE_TYPES as types,
  modelEditSourceType,
  readDigitalSourceType,
} from "../../src/metadata.ts";
import { sampleProfile, tempProject } from "../../src/testing/index.ts";
import { flat, script } from "../fixtures/request-change.ts";

const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));

async function stage(t: TestContext) {
  const project = tempProject();
  t.after(() => project.close());
  const file = (name: string) => join(project.dir, name);
  const cli = async (...args: string[]) => {
    const result = await project.cli([...args, "--json"]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    return result.json!;
  };

  const provider = await script(project.dir, { mask: true });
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
      kind: "still",
    }),
  );
  await writeFile(file("leaf.png"), encodePng(flat(32, 32)));
  const runs = ["--runs", file("runs")];
  const inputs = ["--spec", "spec.json", "--profile", "profile.json", ...runs];
  const source = await cli(
    "stage-source",
    "--source",
    "leaf.png",
    "--digital-source-type",
    "digitalCreation",
    ...inputs,
  );
  const run = String(source["runDir"]);
  const edit = [...runs, "--provider-script", provider.path];
  const pick = (dir: string) =>
    cli("pick", "--run", dir, "--candidate", "c1", "--target", project.dir);
  const change = async () => {
    const picked = await pick(run);
    const review = (picked["library"] as { files: string[] }).files.find((path) =>
      path.endsWith(".review.json"),
    );
    assert.ok(review);
    const region = "0,0,16,16 : paint red";
    const args = ["request-change", review, "--region", region, "--candidates", "1"];
    const result = await cli(...args, ...edit);
    assert.equal(result["job"], "masked-edit");
    return String(result["runDir"]);
  };
  return { file, pick, change };
}

test("model edits keep generated sources generated and mark mixed or unknown sources composite", () => {
  assert.equal(modelEditSourceType(types.generated), types.generated);
  for (const source of [types.human, types.composite, types.undeclared, undefined])
    assert.equal(modelEditSourceType(source), types.composite);
});

test("credits and card classify the edited version", async (t) => {
  const { change, pick, file } = await stage(t);
  const dir = await change();
  assert.equal(
    readDigitalSourceType(await readFile(join(dir, "c1.png")), "image/png"),
    types.composite,
  );
  assert.equal((await json(join(dir, "c1.provenance.json"))).digitalSourceType, types.composite);
  const path = file("assets/leaf.md");
  const origin = async () => parseCard(await readFile(path, "utf8"), path).data["origin"];
  assert.equal(((await origin()) as { kind: string }).kind, "human-made");
  await pick(dir);
  assert.equal(((await origin()) as { kind: string }).kind, "ai-generated");
  const report = await json(file("assets/credits.report.json"));
  assert.equal(report.assets[0].origin, "generated");
  assert.equal(report.assets[0].sourceType, "compositeWithTrainedAlgorithmicMedia");
});
