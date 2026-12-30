import "../fixtures/command-directory.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { createRaster, decodePng, encodePng, getPixel, setPixel } from "../../src/image/raster.ts";
import { readRun } from "../../src/loop.ts";
import { cli } from "../../src/testing/cli.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { gitTarget } from "../fixtures/git.ts";
import { configureStill, passingScript, stageArgs } from "../fixtures/library-stage.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";

approve(passingScript);
async function command(args: string[]) {
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

test("lineup labels mixed run, candidate, pick and local rows on both backgrounds and returns the saved lineup through MCP", async (t) => {
  const world = await syntheticWorld();
  const target = realpathSync(world.targetDir);
  gitTarget(target);
  configureStill(world.profile, "props");
  const { runDir } = await command(
    await stageArgs(world, { kind: "still", assetId: "lantern", subject: "fern" }),
  );
  await command(["pick", "--run", runDir, "--candidate", "c1", "--target", target, "--json"]);
  const candidate = (await readRun(runDir)).candidates[0]!;
  const file = join(runDir, candidate.file);
  const local = join(world.bibleDir, "refs", "den.png");
  const inputs = [runDir, file, join(target, "props", "lantern.md"), local];
  const { cells } = await command([
    "lineup",
    ...inputs.flatMap((i) => ["--input", i]),
    "--out",
    world.dir,
    "--json",
  ]);
  assert.equal(cells.length, 24);
  for (const [i, expected] of [file, file, join(target, "props", "lantern.png"), local].entries()) {
    const row = cells.slice(i * 6, i * 6 + 6);
    for (const cell of row) {
      assert.equal(realpathSync(cell.file), realpathSync(expected));
      assert.equal(cell.row, i + 1);
      assert.equal(cell.subject, ["fern", "fern", "lantern", "den"][i]);
      if (i < 3) assert.equal(cell.candidate, "c1");
      if (i < 2) assert.equal(cell.model, candidate.provenance.models.join(" + "));
    }
    assert.deepEqual(
      row.map((c: { size: number; background: string; scale: number }) => [
        c.size,
        c.background,
        c.scale,
      ]),
      [
        [256, "light", 1],
        [256, "dark", 1],
        [32, "light", 1],
        [32, "light", 6],
        [32, "dark", 1],
        [32, "dark", 6],
      ],
    );
  }
  await checkMcp(t, local, world.dir);
});

test("lineup enlarges the actual thumbnail in solid pixel blocks", async () => {
  const { dir } = await syntheticWorld();
  const input = join(dir, "dot.png");
  const raster = createRaster(64, 64);
  setPixel(raster, 0, 0, [255, 255, 255, 255]);
  await writeFile(input, encodePng(raster));
  const { cells } = await command([
    "lineup",
    "--input",
    input,
    "--size",
    "32",
    "--size",
    "65",
    "--on",
    "dark",
    "--out",
    dir,
    "--json",
  ]);
  assert.equal(cells.length, 3);
  const [small, big, large] = cells;
  assert.deepEqual([small.width, big.width, large.width], [32, 192, 65]);
  assert.ok(big.x >= small.x + 32);
  const sheet = decodePng(await readFile(join(dir, "lineup.png")));
  const pixel = getPixel(sheet, small.x, small.y);
  const background = getPixel(sheet, small.x + 1, small.y);
  assert.deepEqual(background, [28, 31, 38, 255]);
  assert.notDeepEqual(pixel, background);
  for (let y = 0; y < 6; y++)
    for (let x = 0; x < 6; x++) assert.deepEqual(getPixel(sheet, big.x + x, big.y + y), pixel);
  assert.deepEqual(getPixel(sheet, big.x + 6, big.y), background);
});

async function checkMcp(t: import("node:test").TestContext, file: string, dir: string) {
  const client = new Client({ name: "lineup-test", version: "1" });
  await connectMcp(client);
  t.after(() => client.close());
  const result = await client.callTool({
    name: "lineup",
    arguments: { input: [file], size: ["96"], on: ["light"], out: dir },
  });
  const saved = await readFile(join(dir, "lineup.png"));
  assert.deepEqual(
    result.content.find((c) => c.type === "image"),
    { type: "image", mimeType: "image/png", data: saved.toString("base64") },
  );
  const { cells } = result.structuredContent as { cells: { file: string }[] };
  assert.equal(cells.length, 1);
  assert.equal(realpathSync(cells[0]!.file), realpathSync(file));
}
