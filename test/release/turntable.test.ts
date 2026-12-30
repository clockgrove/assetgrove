import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { turntableViews } from "../../src/compare.ts";
import { encodePng } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";
import { drawSubject } from "../fixtures/synthetic.ts";

const views = ["front", "three-quarter", "side", "back"];

async function character(t: TestContext, clip: string, cameras = views) {
  const dir = await mkdtemp(join(tmpdir(), "turntable-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const model = join(dir, "c1.glb");
  await writeFile(
    model,
    syntheticCharacter({ clips: [{ name: clip, durationS: 1, loopClosed: true }] }),
  );
  const folder = join(dir, "c1-character-3d");
  await mkdir(folder);
  // Distinct pixels even for a symmetric model.
  const names = [
    ...cameras,
    `clip-${clip}-0`,
    `${clip}-frames`,
    `${clip}-side`,
    `${clip}-vs-reference`,
  ];
  for (const [i, name] of names.entries())
    await writeFile(join(folder, `${name}.png`), encodePng(drawSubject(64, i * 2)));
  const compare = (n: number, expected: string) =>
    cli([
      "compare",
      model,
      join(folder, `${expected}.png`),
      "--view",
      String(n),
      "--out",
      dir,
      "--json",
    ]);
  return { compare, model };
}

test("numbered views match each named camera image", async (t) => {
  const { compare } = await character(t, "walk");
  for (const [i, name] of views.entries()) {
    const result = await compare(i + 1, name);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).rows[0].identical, true, name);
  }
});

test("view count excludes walk clip artifacts", async (t) => {
  const { compare, model } = await character(t, "walk");
  const result = await compare(5, "front");
  assert.equal(result.code, 2);
  assert.equal(turntableViews(model).length, 4);
});

test("attack clip artifacts leave front at view one", async (t) => {
  const { compare } = await character(t, "attack");
  const result = await compare(1, "front");
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).rows[0].identical, true);
});

test("prefixed side renders follow three-quarter in their camera set", async (t) => {
  const { compare } = await character(t, "walk", [
    "lod0-side",
    "after-summer-three-quarter",
    "after-summer-side",
    "after-summer-front",
  ]);
  for (const [n, name] of [
    "after-summer-front",
    "after-summer-three-quarter",
    "after-summer-side",
    "lod0-side",
  ].entries()) {
    const result = await compare(n + 1, name);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).rows[0].identical, true, name);
  }
});
