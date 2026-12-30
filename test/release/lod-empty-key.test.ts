import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { PROFILE_PRESETS } from "../../src/init.ts";
import { parseGlb, readAccessor, writeGlb } from "../../src/model3d/glb.ts";
import { appendBufferView } from "../../src/model3d/lookdev/edit.ts";
import { validatorCheck } from "../../src/model3d/qa.ts";
import { cli } from "../../src/testing/cli.ts";
import { tempProject } from "../../src/testing/index.ts";
import { lodModel } from "../fixtures/lod.ts";

for (const storage of ["implicit", "sparse"]) {
  test(`lod keeps the ${storage} zero shape key in its named slot`, async (t) => {
    const g = parseGlb(lodModel());
    const mesh = g.json.meshes![0]!;
    const primitive = mesh.primitives[0]!;
    const accessors = g.json.accessors!;
    const count = accessors[primitive.attributes["POSITION"]!]!.count;
    const zero = [0, 0, 0];
    const base = { count, type: "VEC3" as const, componentType: 5126 as const };
    const deltas = new Float32Array(count * 3).fill(0.125);
    const moving =
      accessors.push({
        ...base,
        bufferView: appendBufferView(g, new Uint8Array(deltas.buffer)),
        min: [0.125, 0.125, 0.125],
        max: [0.125, 0.125, 0.125],
      }) - 1;
    const empty = accessors.push({ ...base, min: zero, max: zero }) - 1;
    if (storage === "sparse") {
      accessors[empty]!.sparse = {
        count: 1,
        indices: { bufferView: appendBufferView(g, new Uint8Array(1)), componentType: 5121 },
        values: { bufferView: appendBufferView(g, new Uint8Array(12)) },
      };
    }
    primitive.targets = [{ POSITION: moving }, { POSITION: empty }];
    const extras = { targetNames: ["Move", "Empty"] };
    mesh["extras"] = extras;
    const project = tempProject({ settings: { providers: {} } });
    t.after(() => project.close());
    async function save(name: string, data: unknown) {
      const path = join(project.dir, name);
      await writeFile(path, data instanceof Uint8Array ? data : JSON.stringify(data));
      return path;
    }
    const profile = PROFILE_PRESETS["model-3d"]!();
    Object.assign(profile.model3d!, {
      handoff: { lods: "embedded" },
      turntable: { sizePx: 64 },
      lods: [
        { level: 0, triangleRatio: 1, minScreenHeight: 0.2 },
        { level: 1, triangleRatio: 0.5, minScreenHeight: 0.1 },
        { level: 2, triangleRatio: 0.25, minScreenHeight: 0 },
      ],
    });
    Object.assign(profile.model3d!.budgets!, { lods: 3 });
    const result = await cli([
      "lod",
      "--model",
      await save("model.glb", writeGlb(g)),
      "--provenance",
      await save("record.json", { calls: [], digitalSourceType: "digitalCreation" }),
      "--spec",
      await save("spec.json", { kind: "prop-3d", assetId: "orb", heightM: 1 }),
      "--profile",
      await save("profile.json", profile),
      "--runs",
      join(project.dir, "runs"),
      "--json",
    ]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const { runDir } = JSON.parse(result.stdout);
    const run = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
    const bytes = await readFile(join(runDir, run.candidates[0].file));
    assert.equal((await validatorCheck(bytes)).passed, true);
    const level = parseGlb(bytes);
    assert.equal(level.json.meshes!.length, 3);
    for (const output of level.json.meshes!) {
      assert.deepEqual(output["extras"], extras);
      const targets = output.primitives[0]!.targets!;
      assert.equal(targets.length, 2);
      assert.ok(readAccessor(level, targets[0]!["POSITION"]!).every((v) => v === 0.125));
      const key = targets[1]!["POSITION"]!;
      assert.ok(readAccessor(level, key).every((v) => v === 0));
      assert.deepEqual(level.json.accessors![key]!.min, zero);
      assert.deepEqual(level.json.accessors![key]!.max, zero);
    }
  });
}
