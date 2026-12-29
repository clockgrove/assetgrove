import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { InputError } from "../../src/errors.ts";
import { PROFILE_PRESETS } from "../../src/init.ts";
import { bufferViewBytes, parseGlb, readAccessor, writeGlb } from "../../src/model3d/glb.ts";
import type { Glb } from "../../src/model3d/glb.ts";
import { rigCheck } from "../../src/model3d/lod/qa.ts";
import { levelGlb, simplifyPrimitives } from "../../src/model3d/lod/simplify.ts";
import { appendBufferView } from "../../src/model3d/lookdev/edit.ts";
import { cli } from "../../src/testing/cli.ts";
import { tempProject } from "../../src/testing/index.ts";
import { lodModel } from "../fixtures/lod.ts";
import { floats } from "../fixtures/quadruped.ts";

const primitive = (g: Glb, mesh = 0) => g.json.meshes![mesh]!.primitives[0]!;
const moved = Array.from({ length: 13 }, (_, i) => 100 + i * 37);
function model(rigged = false) {
  const g = parseGlb(lodModel({ rigged }));
  const p = primitive(g);
  const list = g.json.accessors!;
  const count = list[0]!.count;
  const indices = {
    bufferView: appendBufferView(g, new Uint8Array(Uint16Array.from(moved).buffer)),
    componentType: 5123 as const,
  };
  function override(index: number, value: Uint8Array) {
    const bytes = new Uint8Array(value.length * moved.length);
    moved.forEach((_, i) => bytes.set(value, i * value.length));
    list[index]!.sparse = {
      count: moved.length,
      indices,
      values: { bufferView: appendBufferView(g, bytes) },
    };
    return index;
  }
  function morph() {
    const bounds = { min: [0, 0, 0], max: [Math.fround(0.2), 0, 0] };
    const index = list.push({ count, type: "VEC3", componentType: 5126, ...bounds }) - 1;
    return override(index, floats([0.2, 0, 0]));
  }
  function color(dense = false) {
    const red = new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) red.set(dense ? [128, 129, i, 0] : [255, 0, 0, 255], 4 * i);
    const bufferView = appendBufferView(g, red);
    const componentType = dense ? 5120 : 5121;
    const index =
      list.push({ bufferView, count, normalized: true, type: "VEC4", componentType }) - 1;
    if (dense) p.attributes["_RAW"] = index;
    else p.attributes["COLOR_0"] = override(index, Uint8Array.of(0, 0, 255, 255));
    return red;
  }
  return { g, p, override, morph, color };
}

for (const lods of ["embedded", "files"])
  test(`stage-source and lod preserve sparse POSITION in ${lods}`, async (t) => {
    const { g, p, morph } = model();
    p.targets = [{ POSITION: morph() }];
    const project = tempProject({ settings: { providers: {} } });
    t.after(() => project.close());
    async function save(name: string, data: unknown) {
      const path = join(project.dir, name);
      await writeFile(path, data instanceof Uint8Array ? data : JSON.stringify(data));
      return path;
    }
    const profile = PROFILE_PRESETS["model-3d"]!();
    Object.assign(profile.model3d!.budgets!, { lods: 2 });
    Object.assign(profile.model3d!, {
      handoff: { lods },
      turntable: { sizePx: 64 },
      lods: [
        { level: 0, triangleRatio: 1, minScreenHeight: 0.1 },
        { level: 1, triangleRatio: 0.5, minScreenHeight: 0 },
      ],
    });
    async function run(...args: string[]) {
      const result = await cli([...args, "--runs", join(project.dir, "runs"), "--json"]);
      assert.equal(result.code, 0, result.stdout + result.stderr);
      return JSON.parse(result.stdout).runDir as string;
    }
    const source = await save("source.glb", writeGlb(g));
    const spec = await save("spec.json", { kind: "prop-3d", assetId: "orb", heightM: 1 });
    const target = await save("profile.json", profile);
    const args = ["stage-source", "--source", source, "--spec", spec, "--profile", target];
    const staged = await run(...args, "--digital-source-type", "digitalCreation");
    const dir = await run("lod", "--run", staged, "--candidate", "c1");
    const candidate = JSON.parse(await readFile(join(dir, "run.json"), "utf8")).candidates[0];
    const file =
      lods === "files"
        ? candidate.sidecars.find((s: { name: string }) => s.name === "orb.lod1.glb").file
        : candidate.file;
    const level = parseGlb(await readFile(join(dir, file)));
    const key = primitive(level, lods === "files" ? 0 : 1).targets![0]!["POSITION"]!;
    const sources = (await simplifyPrimitives(g, 0.5))[0]!.vertexSources;
    assert.ok(sources.some((v) => moved.includes(v)));
    const expected = [...sources].flatMap((v) => [moved.includes(v) ? Math.fround(0.2) : 0, 0, 0]);
    assert.deepEqual([...readAccessor(level, key)], expected);
  });

test("blue overrides survive on a red prop", async () => {
  const { g, color } = model();
  color();
  const { glb, primitives } = await levelGlb(g, 0.5, 1);
  const sources = primitives[0]!.vertexSources;
  assert.ok(sources.some((v) => moved.includes(v)));
  const colors = readAccessor(glb, primitive(glb).attributes["COLOR_0"]!);
  const expected = [...sources].flatMap((v) => (moved.includes(v) ? [0, 0, 1, 1] : [1, 0, 0, 1]));
  assert.deepEqual([...colors], expected);
});

test("skin, normals, UVs and morph normals keep sparse values", async () => {
  const { g, p, override, morph } = model(true);
  override(p.attributes["JOINTS_0"]!, Uint8Array.of(1, 0, 0, 0));
  override(p.attributes["WEIGHTS_0"]!, floats([1, 0, 0, 0]));
  override(p.attributes["NORMAL"]!, floats([1, 0, 0]));
  override(p.attributes["TEXCOORD_0"]!, floats([0, 0]));
  p.targets = [{ NORMAL: morph() }];
  const { glb, primitives } = await levelGlb(g, 0.5, 1);
  assert.ok(primitives[0]!.vertexSources.some((v) => moved.includes(v)));
  assert.equal(rigCheck(g, glb, 1, primitives).passed, true);
});

test("rig-QA rejects changed colour and morph channels independently", async () => {
  const { g, p, color } = model();
  color();
  p.targets = [{ NORMAL: p.attributes["NORMAL"]! }];
  const { glb, primitives } = await levelGlb(g, 0.5, 1);
  assert.equal(rigCheck(g, glb, 1, primitives).passed, true);
  const target = primitive(glb);
  for (const index of [target.attributes["COLOR_0"]!, target.targets![0]!["NORMAL"]!]) {
    const bytes = bufferViewBytes(glb, glb.json.accessors![index]!.bufferView!);
    bytes[0] = bytes[0]! ^ 1;
    assert.equal(rigCheck(g, glb, 1, primitives).passed, false);
    bytes[0] = bytes[0]! ^ 1;
  }
});

test("dense normalized components keep distinct encodings of minus one", async () => {
  const { g, color } = model();
  const bytes = color(true);
  const { glb, primitives } = await levelGlb(g, 0.5, 1);
  const a = glb.json.accessors![primitive(glb).attributes["_RAW"]!]!;
  const raw = bufferViewBytes(glb, a.bufferView!);
  primitives[0]!.vertexSources.forEach((v, i) =>
    assert.deepEqual(raw.slice(i * 4, i * 4 + 4), bytes.slice(v * 4, v * 4 + 4)),
  );
});

test("dense base with invalid sparse indices is refused", async () => {
  const { g, p, color } = model();
  color();
  const sparse = g.json.accessors![p.attributes["COLOR_0"]!]!.sparse!;
  bufferViewBytes(g, sparse.indices.bufferView).fill(0);
  assert.throws(() => readAccessor(g, p.attributes["COLOR_0"]!), InputError);
  await assert.rejects(levelGlb(g, 0.5, 1), InputError);
});
