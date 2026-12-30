import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { BIBLE_PRESETS, serializeBible } from "../../src/bible.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

const script = fileURLToPath(new URL("../fixtures/identity-script.ts", import.meta.url));
approve(script);

async function fixture(t: TestContext) {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "eval-inputs-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bible = join(root, "BIBLE.md");
  const cases = join(root, "cases.json");
  const profile = join(root, "profile.json");
  const data = structuredClone(BIBLE_PRESETS["cozy-storybook"]!);
  data.world = "Synthetic";
  data.referenceLicense = "NOASSERTION";
  data.identities = {};
  for (const name of ["fox", "owl"]) {
    data.identities[name] = {
      approved: true,
      version: name,
      turnaround: name + ".png",
      references: [name + "-side.png"],
      signatureFeatures: ["stripes"],
      proportions: "round",
      palette: ["#b45a28"],
    };
  }
  async function picture(name: string, red: number) {
    const raster = createRaster(24, 24);
    setPixel(raster, 3, 3, [red, 90, 40, 255]);
    await writeFile(join(root, name), encodePng(raster));
  }
  for (const [i, name] of [
    "fox.png",
    "owl.png",
    "fox-side.png",
    "owl-side.png",
    "candidate.png",
  ].entries())
    await picture(name, i);
  await writeFile(bible, serializeBible(data, "# Synthetic\n\n## Do's and Don'ts\nDo.\n"));
  await writeFile(cases, JSON.stringify([{ image: "candidate.png", subject: "fox", same: true }]));
  await writeFile(profile, JSON.stringify(syntheticProfile({ identity: { question: "cast" } })));
  const args = [
    "identity-eval",
    "--bible",
    bible,
    "--cases",
    cases,
    "--profile",
    profile,
    "--runs",
    join(root, "runs"),
    "--provider-script",
    script,
    "--json",
  ];
  async function run() {
    const out = await cli(args);
    assert.equal(out.code, 0, out.stdout + out.stderr);
    return JSON.parse(out.stdout);
  }
  process.env["IDENTITY_TEST_VISION"] = '{"consistent":true,"conflicts":[]}|{"choice":"fox"}';
  t.after(() => {
    delete process.env["IDENTITY_TEST_VISION"];
  });
  return { picture, run };
}

test("a paid cast evaluation is reused until a reference changes", async (t) => {
  const { run, picture } = await fixture(t);
  const first = await run();
  const repeat = await run();
  assert.equal(repeat.runDir, first.runDir);
  assert.equal(repeat.reused, true);
  await picture("owl.png", 200);
  const next = await run();
  assert.notEqual(next.digest, first.digest);
  assert.notEqual(next.runDir, first.runDir);
  assert.equal(next.reused, false);
  assert.equal(next.scored, 1);
});
