import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { sidesBeside } from "../../src/model3d/side-files.ts";
import { parseGlb } from "../../src/model3d/glb.ts";
import { decodeImage, encodePng } from "../../src/image/raster.ts";
import { drawSubject } from "../fixtures/synthetic.ts";
import { lookdevModel as fixture } from "../fixtures/lookdev-model.ts";

test("a second look-dev stages and hands off the omitted winter maps", async () => {
  const { source, pick, repeat } = await fixture();
  const second = await repeat();
  assert.equal(second.code, 0, second.stdout + second.stderr);
  const {
    runDir,
    candidates: [candidate],
  } = JSON.parse(second.stdout);
  const target = await pick(runDir, "repainted");
  const tint = "kit.tint.winter.png";
  const expected = await readFile(join(source, tint));
  const sides = new Map<string, string>(
    candidate.sidecars.map((s: { name: string; file: string }) => [s.name, s.file]),
  );
  assert.equal(sides.size, candidate.sidecars.length);
  assert.deepEqual(await readFile(join(runDir, sides.get(tint)!)), expected);
  assert.deepEqual(decodeImage(await readFile(join(target, tint))), decodeImage(expected));
  for (const path of [join(runDir, candidate.file), join(target, "kit.glb")]) {
    const glb = parseGlb(await readFile(path));
    const names = glb.json.images!.flatMap((i) => (i.uri ? [i.uri] : []));
    assert.ok(names.includes(tint));
    for (const name of names) {
      assert.ok(sides.has(name), name);
      assert.ok((await readFile(join(target, name))).length > 0);
      assert.ok((await readFile(join(runDir, sides.get(name)!))).length > 0);
    }
  }
  const manifest = JSON.parse(await readFile(join(target, "manifest.json"), "utf8"));
  assert.deepEqual(Object.keys(manifest.groom), ["summer"]);
});

test("a missing inherited tint refuses look-dev before prompt policy", async () => {
  const { source, runs, repeat } = await fixture();
  await unlink(join(source, "kit.tint.winter.png"));
  const result = await repeat();
  assert.equal(result.code, 2, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).error.code, "invalid_input");
  assert.equal(existsSync(runs), false);
});

test("a staged look-dev reads named images by their recorded path and hash", async () => {
  const { runDir, candidate } = await fixture();
  const glb = parseGlb(await readFile(join(runDir, candidate.file)));
  const tint = candidate.sidecars.find((s: { name: string }) => s.name === "kit.tint.winter.png");
  const collect = async () => (await sidesBeside(glb, runDir, candidate.sha256)).map((s) => s.name);
  assert.ok((await collect()).includes(tint.name));
  await writeFile(join(runDir, tint.file), encodePng(drawSubject(64, 0)));
  assert.ok(!(await collect()).includes(tint.name));
});

test("editing an inherited tint changes the dry and executed run directory", async () => {
  const { source, repeat } = await fixture();
  const before = JSON.parse((await repeat()).stdout).runDir;
  const name = "kit.tint.winter.png";
  const bytes = encodePng(drawSubject(64, 0));
  await writeFile(join(source, name), bytes);
  const dry = JSON.parse((await repeat("summer", true)).stdout);
  assert.notEqual(dry.runDir, before);
  const result = await repeat();
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const {
    runDir,
    candidates: [candidate],
  } = JSON.parse(result.stdout);
  assert.equal(runDir, dry.runDir);
  const tint = candidate.sidecars.find((s: { name: string }) => s.name === name);
  assert.deepEqual(await readFile(join(runDir, tint.file)), Buffer.from(bytes));
});

test("a requested winter coat can regenerate its missing tint", async () => {
  const { source, repeat } = await fixture();
  await unlink(join(source, "kit.tint.winter.png"));
  const result = await repeat("winter");
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.ok(
    JSON.parse(result.stdout).candidates[0].sidecars.some(
      (s: { name: string }) => s.name === "kit.tint.winter.png",
    ),
  );
});
