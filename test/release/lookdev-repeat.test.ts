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
import type { StagedCandidate } from "../../src/loop.ts";
import { cli } from "../../src/testing/cli.ts";
import { quadrupedTemplate } from "../fixtures/quadruped.ts";

test("chain a staged and picked summer and winter look", async (t) => {
  const first = await fixture();
  await t.test(
    "lod and rig preserve look-dev side files from staged and picked models",
    async () => {
      const { dir, spec, profile, source, runDir, candidate } = first;
      const runs = join(dir, "chains");
      const target = JSON.parse(await readFile(profile, "utf8"));
      const picked = join(source, "kit.glb");
      const record = join(dir, "provenance.json");
      await writeFile(record, JSON.stringify(candidate.provenance));
      const stagedArgs = [
        "--model",
        join(runDir, candidate.file),
        "--provenance",
        record,
        "--spec",
        spec,
      ];
      const pickedArgs = [
        "--model",
        picked,
        "--provenance",
        picked + ".provenance.json",
        "--spec",
        spec,
      ];
      function images(c: StagedCandidate) {
        return Object.fromEntries((c.sidecars ?? []).map((s) => [s.name, s.sha256]));
      }
      const expected = images(candidate);
      assert.ok(candidate.fields.identity);
      assert.ok(expected["kit.groom.summer.length.png"]);
      async function run(command: string, args: string[], afterPick = false) {
        const result = await cli([
          command,
          ...args,
          "--profile",
          profile,
          "--runs",
          runs,
          "--json",
        ]);
        assert.equal(result.code, 0, result.stdout + result.stderr);
        const output = JSON.parse(result.stdout);
        const c: StagedCandidate = output.candidates[0];
        assert.deepEqual(c.fields["identity"], candidate.fields.identity);
        if (afterPick) {
          // Pick stamps the images, so compare their pixels with the original run.
          assert.deepEqual(Object.keys(images(c)).sort(), Object.keys(expected).sort());
          for (const side of c.sidecars ?? []) {
            const original = (candidate as StagedCandidate).sidecars!.find(
              (s) => s.name === side.name,
            )!;
            assert.deepEqual(
              decodeImage(await readFile(join(output.runDir, side.file))),
              decodeImage(await readFile(join(runDir, original.file))),
            );
          }
        } else {
          assert.deepEqual(images(c), expected);
        }
        const {
          meshes,
          nodes,
          skins,
          images: references,
        } = parseGlb(await readFile(join(output.runDir, c.file))).json;
        return { sha256: c.sha256, structure: { meshes, nodes, skins, references } };
      }
      target.model3d.budgets.lods = 2;
      target.model3d.lods = [
        { level: 0, triangleRatio: 1, minScreenHeight: 0.15 },
        { level: 1, triangleRatio: 0.5, minScreenHeight: 0 },
      ];
      await writeFile(profile, JSON.stringify(target));
      const baseline = await run("lod", ["--run", runDir, "--candidate", candidate.id]);
      assert.deepEqual(await run("lod", stagedArgs), baseline);
      assert.deepEqual((await run("lod", pickedArgs, true)).structure, baseline.structure);

      delete target.model3d.lods;
      await writeFile(join(dir, "rig.json"), JSON.stringify(quadrupedTemplate()));
      target.model3d.rig = { template: "rig.json", kind: "synthetic-quadruped" };
      await writeFile(profile, JSON.stringify(target));
      assert.deepEqual(
        (await run("rig", stagedArgs)).structure,
        (await run("rig", pickedArgs, true)).structure,
      );
    },
  );

  await t.test("a missing inherited tint refuses look-dev before prompt policy", async () => {
    const { source, runs, repeat } = first;
    const path = join(source, "kit.tint.winter.png");
    const bytes = await readFile(path);
    await unlink(path);
    const result = await repeat().finally(() => writeFile(path, bytes));
    assert.equal(result.code, 2, result.stdout + result.stderr);
    assert.equal(JSON.parse(result.stdout).error.code, "invalid_input");
    assert.equal(existsSync(runs), false);
  });

  const second = await first.repeat();
  await t.test("a second look-dev stages and hands off the omitted winter maps", async () => {
    const { source, pick } = first;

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

  await t.test("editing an inherited tint changes the dry and executed run directory", async () => {
    const { source, repeat } = first;
    const before = JSON.parse(second.stdout).runDir;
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

  await t.test("a requested winter coat can regenerate its missing tint", async () => {
    const { source, repeat } = first;
    await unlink(join(source, "kit.tint.winter.png"));
    const result = await repeat("winter");
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.ok(
      JSON.parse(result.stdout).candidates[0].sidecars.some(
        (s: { name: string }) => s.name === "kit.tint.winter.png",
      ),
    );
  });
  await t.test("a staged look-dev reads named images by their recorded path and hash", async () => {
    const { runDir, candidate } = first;
    const glb = parseGlb(await readFile(join(runDir, candidate.file)));
    const tint = candidate.sidecars.find((s: { name: string }) => s.name === "kit.tint.winter.png");
    const collect = async () =>
      (await sidesBeside(glb, runDir, candidate.sha256)).map((s) => s.name);
    assert.ok((await collect()).includes(tint.name));
    await writeFile(join(runDir, tint.file), encodePng(drawSubject(64, 0)));
    assert.ok(!(await collect()).includes(tint.name));
  });
});
