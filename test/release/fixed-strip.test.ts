import { isolatedCli } from "../fixtures/isolated-cli.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { encodePng } from "../../src/image/raster.ts";
import { sha256Hex } from "../../src/library/canonical.ts";
import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../../src/metadata.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticStrip } from "../fixtures/strip.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

isolatedCli();

const script = fileURLToPath(new URL("../fixtures/animation-script.ts", import.meta.url));
approve(script);

async function run(args: string[], code = 0) {
  const result = await cli([...args, "--json"]);
  assert.equal(result.code, code, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

async function provenance(strip: string) {
  return JSON.parse(await readFile(`${strip}.provenance.json`, "utf8"));
}

async function setup(t: TestContext, count = 8) {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-fixed-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = join(root, "walk.png");
  const profile = join(root, "profile.json");
  const recipe = join(root, "tidy.json");
  const { strip } = syntheticStrip({ count, style: "painterly", motion: "walk" });
  await writeFile(
    original,
    embedDigitalSourceType(encodePng(strip), "image/png", DIGITAL_SOURCE_TYPES.human),
  );
  await writeFile(
    profile,
    JSON.stringify(syntheticProfile({ frames: { width: 64, height: 64, durationMs: 100 } })),
  );
  await writeFile(
    recipe,
    JSON.stringify({
      format: "assetgrove-recipe/1",
      steps: [{ op: "convert", params: { format: "png" } }],
    }),
  );
  async function tidy() {
    const out = join(root, "tidied.png");
    await run(["recipe", recipe, original, "--out", out]);
    return out;
  }
  function fix(source: string, frame: number, code = 0) {
    return run(
      [
        "fix-frame",
        "--strip",
        source,
        "--family",
        "walk",
        "--profile",
        profile,
        "--frame",
        String(frame),
        "--from",
        String(frame - 1),
        "--out",
        join(root, `fixed-${frame}`),
        "--provider-script",
        script,
      ],
      code,
    );
  }
  async function render(source: string, code = 0) {
    return run(
      [
        "rendition",
        "--recipes",
        root,
        "--recipe",
        "tidy",
        "--source",
        source,
        "--source-sha256",
        sha256Hex(await readFile(source)),
        "--out",
        join(root, "out"),
      ],
      code,
    );
  }
  return { original, tidy, fix, render };
}

test("successive fixes keep recipe sources and steps", async (t) => {
  const { tidy, fix } = await setup(t, 4);
  const source = await tidy();
  const recipe = await provenance(source);
  const first = await fix(source, 2);
  const second = await fix(first.stripPath, 3);
  const record = await provenance(second.stripPath);
  assert.equal(record.generator, "transform");
  assert.deepEqual(record.parameters.sources, recipe.sources);
  assert.deepEqual(record.steps.slice(0, recipe.steps.length), recipe.steps);
  assert.deepEqual(
    record.fixes.map((f: { frame: number }) => f.frame),
    [2, 3],
  );
});

test("rendition accepts a fixed recipe output", async (t) => {
  const { tidy, fix, render } = await setup(t);
  const first = await fix(await tidy(), 2);
  await render(first.stripPath);
});

test("untreated strips support successive fixes and rendition", async (t) => {
  const { original, fix, render } = await setup(t, 4);
  const first = await fix(original, 2);
  const second = await fix(first.stripPath, 3);
  assert.equal((await provenance(second.stripPath)).fixes.length, 2);
  await render(first.stripPath);
});

test("matching raw outputs can follow unrelated ones and are required", async (t) => {
  const { tidy, fix, render } = await setup(t);
  const source = await tidy();
  const record = await provenance(source);
  const other = { ...record.outputs[0], pixels: "0".repeat(64), sha256: "0".repeat(64) };
  const save = (outputs: unknown[]) =>
    writeFile(`${source}.provenance.json`, JSON.stringify({ ...record, outputs }));
  await save([other]);
  await fix(source, 2, 2);
  await render(source, 2);
  await save([other, ...record.outputs]);
  await fix(source, 2);
  await render(source);
});

test("mismatched strip bytes refuse the fixed record", async (t) => {
  const { original, fix, render } = await setup(t);
  const first = await fix(original, 2);
  await writeFile(first.stripPath, await readFile(original));
  assert.equal((await fix(first.stripPath, 3, 2)).error.code, "provenance_mismatch");
  assert.equal((await render(first.stripPath, 2)).error.code, "provenance_mismatch");
});

test("a fixed recipe record with changed bytes fails binding checks", async (t) => {
  const { original, tidy, fix, render } = await setup(t);
  const first = await fix(await tidy(), 2);
  await writeFile(first.stripPath, await readFile(original));
  assert.equal((await fix(first.stripPath, 3, 2)).error.code, "provenance_mismatch");
  assert.equal((await render(first.stripPath, 2)).error.code, "provenance_mismatch");
});
