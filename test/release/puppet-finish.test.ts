import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster } from "../../src/image/raster.ts";
import { browserSource, type Rig } from "../../src/puppet/runtime.ts";
import { silhouette } from "../../src/puppet/review.ts";
import { finished } from "../../src/puppet/finish.ts";

const player: typeof import("../../src/puppet/runtime.ts") = await import(
  "data:text/javascript;base64," + Buffer.from(browserSource()).toString("base64")
);

function standing(rig: Rig, parts: ReturnType<typeof finished>) {
  const layers = player.pose(rig, parts, null, 0);
  const limb = layers[1]!;
  const image = parts[limb.picture]!;
  const fade = player.joint(rig, parts, layers, limb)!;
  return (x: number, y: number) => fade.alpha(x, y, image.data[4 * (y * image.width + x) + 3]!);
}

const solid = (width: number, height: number) => {
  const r = createRaster(width, height);
  r.data.fill(255);
  return r;
};
const rig: Rig = {
  height: 60,
  images: { body: "body.png", leg: "leg.png" },
  parts: [
    {
      name: "body",
      parent: null,
      pin: [0.5, 0.5],
      attach: [0, 0],
      rest: 0,
      far: false,
      pictures: ["body"],
    },
    {
      name: "leg",
      parent: "body",
      pin: [0.5, 0],
      attach: [0.5, 0.5],
      rest: 0,
      far: false,
      soft: true,
      pictures: ["leg"],
    },
  ],
  cycles: {},
};

test("a soft limb fades where it lies on its parent and stays whole below it", () => {
  const parts = { body: solid(200, 100), leg: solid(40, 100) };
  const out = finished(rig, parts, ["leg"]);
  const alpha = standing(rig, out);
  assert.ok(alpha(20, 1) < 40, "the top edge is gone");
  assert.ok(alpha(20, 25) > 230, "its middle stays");
  for (const y of [55, 80, 99]) assert.equal(alpha(0, y), 255, "below the body it keeps its edge");
  assert.equal(parts.leg.data[3], 255, "the painted picture is not changed");
  assert.equal(finished(rig, parts, []).leg, parts.leg, "a supplied picture is never faded");
});

test("both pieces end round at a joint that bends, however far the paint runs past it", () => {
  const limbs: Rig = {
    height: 60,
    images: { body: "body.png", thigh: "thigh.png", shin: "shin.png" },
    parts: [
      {
        name: "body",
        parent: null,
        pin: [0.5, 0.5],
        attach: [0, 0],
        rest: 0,
        far: false,
        pictures: ["body"],
      },
      {
        name: "thigh",
        parent: "body",
        pin: [0.5, 0.1],
        attach: [0.5, 0.9],
        rest: 0,
        far: false,
        pictures: ["thigh"],
      },
      {
        name: "shin",
        parent: "thigh",
        pin: [0.5, 0.3],
        attach: [0.5, 0.6],
        rest: 0,
        far: false,
        bends: true,
        pictures: ["shin"],
      },
    ],
    cycles: {},
  };
  const parts = { body: solid(60, 60), thigh: solid(20, 100), shin: solid(20, 100) };
  const out = finished(limbs, parts, ["body", "thigh", "shin"]);
  const alpha = (key: "thigh" | "shin", x: number, y: number) =>
    out[key]!.data[4 * (y * 20 + x) + 3]!;
  assert.deepEqual(
    [0, 40, 59, 66].map((y) => alpha("thigh", 10, y)),
    [255, 255, 255, 255],
  );
  assert.deepEqual(
    [72, 99].map((y) => alpha("thigh", 10, y)),
    [0, 0],
  );
  assert.equal(alpha("thigh", 0, 68), 0, "its corner is round");
  assert.deepEqual(
    [99, 31, 22].map((y) => alpha("shin", 10, y)),
    [255, 255, 255],
  );
  assert.deepEqual(
    [0, 17].map((y) => alpha("shin", 10, y)),
    [0, 0],
  );
  assert.equal(out.body, parts.body);

  // A load in the hand can be taller than the elbow. Only the limb's own stub is cut.
  const held = createRaster(60, 100);
  const paint = (x0: number, x1: number, y0: number, y1: number) => {
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) held.data.fill(255, 4 * (y * 60 + x), 4 * (y * 60 + x) + 4);
  };
  paint(0, 20, 0, 100);
  paint(20, 60, 80, 100);
  paint(30, 60, 5, 80);
  limbs.parts[2]!.pin = [10 / 60, 0.3];
  const kept = finished(limbs, { ...parts, shin: held }, ["shin"]).shin!;
  const there = (x: number, y: number) => kept.data[4 * (y * 60 + x) + 3]!;
  assert.deepEqual([there(10, 2), there(45, 5), there(45, 60)], [0, 255, 255]);
});

const limb = (name: string, parent: string | null, more: Partial<Rig["parts"][number]>) => ({
  name,
  parent,
  pin: [0.5, 0.1] as [number, number],
  attach: [0.5, 0.5] as [number, number],
  rest: 0,
  far: false,
  pictures: [name],
  ...more,
});
const made = (parts: Rig["parts"]): Rig => ({
  height: 60,
  images: Object.fromEntries(parts.flatMap((p) => p.pictures).map((k) => [k, k + ".png"])),
  parts,
  cycles: {},
});

test("a foot keeps its heel, every alternative is rounded and the body keeps its hem", () => {
  const rig = made([
    limb("coat", null, { pin: [0.5, 0.5], attach: [0, 0] }),
    limb("shin", "coat", { bends: true, attach: [0.5, 0.8] }),
    // The ankle sits near the back of the foot, so the middle of the paint is far ahead of it.
    limb("foot", "shin", { bends: true, pin: [0.2, 0.3], attach: [0.5, 0.9] }),
    limb("fist", "coat", {
      bends: true,
      pin: [0.5, 0.5],
      pictures: ["fist", "open"],
      offsets: { open: [0, -20] },
    }),
  ]);
  const parts = {
    coat: solid(100, 100),
    shin: solid(20, 100),
    foot: solid(100, 40),
    fist: solid(20, 100),
    open: solid(20, 120),
  };
  const out = finished(rig, parts, Object.keys(parts));
  const alpha = (key: keyof typeof parts, x: number, y: number) =>
    out[key]!.data[4 * (y * parts[key].width + x) + 3]!;
  assert.equal(out.coat, parts.coat);
  for (const y of [13, 25, 39]) assert.equal(alpha("foot", 0, y), 255, "the heel stays");
  assert.deepEqual([alpha("fist", 10, 30), alpha("fist", 10, 60)], [0, 255]);
  assert.deepEqual([alpha("open", 10, 50), alpha("open", 10, 80)], [0, 255]);
});

test("a soft arm that hangs over its body all the way down only melts in at the top", () => {
  const rig = made([
    limb("body", null, { pin: [0.5, 0.5], attach: [0, 0] }),
    limb("arm", "body", { soft: true, attach: [0.5, 0.1] }),
  ]);
  const out = finished(rig, { body: solid(300, 400), arm: solid(40, 250) }, ["arm"]);
  const alpha = standing(rig, out);
  assert.ok(alpha(0, 25) < 20);
  for (const y of [120, 200, 249]) assert.equal(alpha(0, y), 255);
});

test("a stretched picture is wider and no taller", () => {
  const rig = made([
    limb("body", null, { attach: [0, 0] }),
    limb("leg", "body", { wide: 1.5 }),
    limb("far_leg", "body", { wide: 9, far: true, pictures: ["leg"] }),
  ]);
  const { leg } = finished(rig, { body: solid(50, 50), leg: solid(20, 80) }, ["leg"]);
  assert.deepEqual([leg!.width, leg!.height, leg!.data[3]], [30, 80, 255]);
});

test("the outline takes in separate and faint pieces, and stays away on a ground it cannot tell", () => {
  const paint = (width: number, height: number, at: (x: number, y: number) => number[]) => {
    const r = createRaster(width, height);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) r.data.set(at(x, y), 4 * (y * width + x));
    return r;
  };
  const spirit = paint(100, 100, (x, y) => [
    ...[90, 90, 200],
    x > 30 && x < 70 && ((y > 5 && y < 30) || (y > 40 && y < 95)) ? 110 : 0,
  ]);
  assert.deepEqual(silhouette(spirit)!.box, { x: 31, y: 6, width: 39, height: 89 });
  const woven = paint(100, 100, (x, y) =>
    (x >> 2) % 2 === (y >> 2) % 2 ? [20, 20, 20, 255] : [200, 200, 200, 255],
  );
  assert.equal(silhouette(woven), undefined);
  const shaded = paint(100, 100, (x, y) => {
    const far = Math.hypot(x - 50, y - 50) / 70;
    return x > 40 && x < 60 && y > 40 && y < 60
      ? [20, 20, 20, 255]
      : Array(3)
          .fill(Math.round(140 + 80 * (1 - far)))
          .concat(255);
  });
  assert.equal(silhouette(shaded), undefined);
  // One soft pixel does not make a flat picture transparent, and a cut-out may fill its frame.
  const flat = paint(100, 100, (x, y) =>
    x > 30 && x < 60 && y > 20 && y < 80 ? [90, 40, 20, 255] : [220, 220, 220, x + y ? 255 : 252],
  );
  assert.deepEqual(silhouette(flat)!.box, { x: 31, y: 21, width: 29, height: 59 });
  const robot = paint(50, 80, (x, y) => [90, 90, 90, x + y ? 255 : 0]);
  assert.equal(silhouette(robot)!.box.width, 50);
});
