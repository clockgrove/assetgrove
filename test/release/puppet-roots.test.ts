import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { resampleTo } from "../../src/image/resample.ts";
import { finished } from "../../src/puppet/finish.ts";
import { makePuppet, project } from "../../src/puppet/stage.ts";
import { checked, plan } from "../fixtures/painted-script.ts";

async function build(t: TestContext, exposed: boolean, start = 0) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "roots-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ids = ["back", "body", "front"];
  const sheet = createRaster(768, 512);
  for (const [left, width] of [
    [0, 80],
    [120, 400],
    [600, 80],
  ] as const)
    for (let y = 0; y < 400; y++)
      for (let x = 0; x < width; x++)
        setPixel(sheet, left + x, y, [
          255,
          0,
          0,
          width === 80 && (y >= 395 || (y < 4 && x >= 60)) ? 96 : 255,
        ]);
  const parts = ids.map((name) => ({
    name,
    parent: name === "body" ? null : "body",
    pictures: [name],
    far: false,
    soft: name === "front",
    pin: [0.5, 0.02],
    attach: [0.5, exposed ? (name === "back" ? 0.01 : 0.04) : 0.5],
    rest: 0,
  }));
  const moments = [start, -180].map((front) => ({
    angles: { body: 0, back: 0, front },
    height: 400,
  }));
  const rig = join(dir, "rig.json");
  await writeFile(
    rig,
    JSON.stringify({
      parts,
      height: 400,
      cycles: { wave: { travels: false, moments } },
      images: Object.fromEntries(ids.map((id) => [id, id + ".png"])),
    }),
  );
  const descriptions = ids.map((name) => ({
    name,
    pictures: { [name]: name === "body" ? name : "short soft root for overlap, soft fur tips" },
  }));
  const list = join(dir, "parts.json");
  await writeFile(list, JSON.stringify(descriptions));
  const input = await project({ rig, parts: list });
  const calls: string[] = [];
  let shapes: string | undefined;
  const paints: string[] = [];
  const result = await makePuppet(
    input,
    sheet,
    dir,
    async (_prompt, images, schema) => {
      const role = images[1]?.role ?? images[0]!.role;
      calls.push(role);
      if (role === "shapes") {
        shapes = images[1]!.sha256;
        return schema.parse({
          labels: ids.map((name, i) => ({ name, value: [i + 1] })),
          faults: [],
          warnings: [],
        });
      }
      if (role === "cutouts") {
        assert.equal(images[0]!.sha256, shapes);
        return schema.parse(JSON.parse(checked(3).text));
      }
      return schema.parse(plan(input.specs));
    },
    async (prompt) => {
      paints.push(prompt);
      return encodePng(sheet);
    },
    true,
    undefined,
    undefined,
    () => {},
  );
  assert.deepEqual(calls, ["approved", "shapes", "cutouts"]);
  assert.equal(paints.length, 1);
  return { input, result, prompt: paints[0]! };
}

test("covered roots and distant soft tips keep their paint on a clean sheet", async (t) => {
  const { input, result } = await build(t, false);
  assert.deepEqual(result.warnings, []);
  for (const id of ["front", "back"]) assert.equal(input.parts[id]!.data.at(-1), 96);
});

test("a sheet reports a rear root at rest and a front root exposed only between moments", async (t) => {
  const { result, prompt } = await build(t, true);
  assert.deepEqual(
    result.warnings.map((w) => JSON.parse(w.slice(w.indexOf("{"))).part),
    ["back", "front"],
  );
  for (const id of ["back", "front"]) {
    const request = prompt.split("\n").find((line) => line.includes(" / " + id + ": "))!;
    assert.ok(request.includes("soft fur tips"));
    assert.ok(!request.includes("soft root"));
  }
});

test("a blend from rest to a held pose exposes the front root", async (t) => {
  const { result } = await build(t, true, -180);
  assert.deepEqual(
    result.warnings.map((w) => JSON.parse(w.slice(w.indexOf("{"))).part),
    ["back", "front"],
  );
});

test("narrow outlines stay clear of fade warnings through fitting", async (t) => {
  const {
    result: { rig },
    input: { parts },
  } = await build(t, false);
  const { rootWarnings } = await import("../../src/puppet/roots.ts");
  const front = rig.parts.find((p) => p.name === "front")!;
  front.attach = [0.5, 0.95];
  front.wide = 1.15;
  function limb(slope: number, edge: number) {
    const image = createRaster(80, 200);
    for (let y = 0; y < image.height; y++)
      for (let x = 0; x < image.width; x++) {
        const distance = x - Math.floor(y * slope);
        setPixel(image, x, y, [
          255,
          0,
          0,
          distance < 0 ? 0 : distance < edge ? 80 * (distance + 1) : 255,
        ]);
      }
    return image;
  }
  const straight = { ...parts, front: limb(0, 1) };
  const slant = resampleTo(
    limb(0.2, 1),
    0.93,
    { x: 0, y: 0 },
    { width: 74, height: 186 },
    "antialiased",
  );
  for (const images of [
    finished(rig, straight, ["front"]),
    { ...parts, front: slant },
    { ...parts, front: limb(0, 2) },
  ])
    assert.deepEqual(rootWarnings(rig, images), []);
});
