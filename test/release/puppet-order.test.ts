import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { decodePng } from "../../src/image/raster.ts";
import { adapt, correct, fit } from "../../src/puppet/cast.ts";
import type { Part, Rig } from "../../src/puppet/runtime.ts";
import { makePuppet, project } from "../../src/puppet/stage.ts";
import { drawing, plan } from "../fixtures/painted-script.ts";

function part(name: string, parent: string | null, soft = false, far = false): Part {
  return {
    name,
    parent,
    soft,
    far,
    pictures: [name],
    pin: [0.5, 0],
    attach: [0.5, 1],
    rest: 0,
    bends: false,
  };
}
const parts = [
  { ...part("other", "body", true, true), rest: 7 },
  part("thigh", "body", true),
  part("shin", "thigh"),
  part("far_foot", "shin", true),
  part("foot", "shin"),
  part("body", null),
  part("arm", "body"),
];
const original = parts.map((p) => p.name);
const ordered = ["other", "far_foot", "body", "thigh", "shin", "foot", "arm"];
const rig: Rig = {
  parts,
  height: 64,
  images: Object.fromEntries(original.map((id) => [id, id + ".png"])),
  cycles: {},
};
const side = decodePng(drawing());
const pictures = Object.fromEntries(original.map((id) => [id, side]));
const names = (value: Rig) => value.parts.map((p) => p.name);

async function assemble(
  t: TestContext,
  soft: boolean,
  change = {},
  supplied = false,
  fixed = false,
) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "order-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const file of Object.values(rig.images)) await writeFile(join(dir, file), drawing());
  const path = join(dir, "rig.json");
  if (supplied) await writeFile(path, JSON.stringify(rig));
  const input = await project(
    supplied
      ? { rig: path, cycles: fixed ? "idle" : undefined }
      : { pictures: dir, cycles: "idle" },
  );
  // The first part is left out, so it rests.
  const [still, ...moving] = original;
  const angles = moving.map((name) => ({ name, value: 0 }));
  const motion = {
    warnings: [],
    cycles: [
      {
        name: "idle",
        value: { travels: false, moments: [{ angles, height: 64, contact: null, rise: null }] },
      },
    ],
  };
  const result = await makePuppet(
    input,
    side,
    dir,
    async (_prompt, _images, schema, kind) => {
      if (kind === "short") return schema.parse(plan(input.specs));
      if (kind === "correction") return schema.parse({ faults: [], change });
      return schema.parse(
        fixed
          ? motion
          : {
              ...motion,
              height: 64,
              parts: parts.map(({ pictures, ...p }) => ({
                ...p,
                soft: p.name === "thigh" ? soft : p.soft,
                size: null,
                offsets: null,
              })),
            },
      );
    },
    async () => assert.fail(),
    false,
    undefined,
    undefined,
    () => {},
  );
  if (!supplied) assert.equal(result.rig.cycles.idle!.moments[0]!.angles[still!], 7);
  return names(result.rig);
}

test("joint placement moves the soft thigh and near descendants ahead of the body", async (t) => {
  // Clearing soft in the correction isolates the order set by the first reading.
  assert.deepEqual(await assemble(t, true, { parts: { thigh: { soft: false } } }), ordered);
});
test("a covered thigh stays behind the body", async (t) => {
  assert.deepEqual(await assemble(t, false), original);
});
test("supplied rigs keep their order with and without new motion", async (t) => {
  for (const fixed of [false, true])
    assert.deepEqual(await assemble(t, true, {}, true, fixed), original);
});
const change = { parts: { thigh: { soft: true } } };
test("a soft correction moves the thigh in the same round", async (t) => {
  assert.deepEqual(await assemble(t, false, change), ordered);
});
test("cast adaptation orders the copy and preserves the source", () => {
  const plan = original.map((id) => ({
    id,
    part: id,
    value: id,
    side: "single" as const,
    box: { left: 0, top: 0, right: 1, bottom: 1 },
  }));
  assert.deepEqual(names(adapt(rig, { add: [], remove: [] }, plan).rig), ordered);
  assert.deepEqual(names(rig), original);
});
test("cast fitting accepts soft and moves the thigh", () => {
  const source = structuredClone(rig);
  source.parts[1]!.soft = false;
  assert.deepEqual(names(correct(source, pictures, fit.parse(change)).rig), ordered);
});
test("moving soft siblings keeps tucked descendants and sibling layers in order", () => {
  const source = {
    ...rig,
    parts: [
      part("foot", "shin"),
      part("shin", "thigh"),
      part("thigh", "body", true),
      part("arm", "body", true),
      part("body", null),
      part("other", "arm"),
      part("far_foot", "shin", true),
    ],
  };
  assert.deepEqual(names(correct(source, pictures, fit.parse({})).rig), [
    "body",
    "foot",
    "shin",
    "thigh",
    "arm",
    "other",
    "far_foot",
  ]);
});
test("a far paw and what it carries go in front of its far leg, behind the body", () => {
  const limbs = [
    part("far_paw", "far_leg", true, true),
    part("lantern", "far_paw"),
    part("far_leg", "body", true, true),
    part("body", null),
    part("leg", "body", true),
  ];
  const images = Object.fromEntries(limbs.map((p) => [p.name, p.name + ".png"]));
  const pictures = Object.fromEntries(limbs.map((p) => [p.name, side]));
  const source = { ...rig, images, parts: limbs };
  assert.deepEqual(names(correct(source, pictures, fit.parse({})).rig), [
    "far_leg",
    "far_paw",
    "lantern",
    "body",
    "leg",
  ]);
});
