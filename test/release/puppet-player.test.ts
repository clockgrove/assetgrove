import assert from "node:assert/strict";
import { test } from "node:test";
import { walkingFigure } from "../../src/layer-walk.ts";
import { browserSource, type Part, type Rig } from "../../src/puppet/runtime.ts";

const moduleUrl = `data:text/javascript;base64,${Buffer.from(browserSource()).toString("base64")}`;
const player: typeof import("../../src/puppet/runtime.ts") = await import(moduleUrl);
const images = {
  panel: { width: 60, height: 80 },
  link: { width: 10, height: 50 },
  lit: { width: 10, height: 50 },
};
function figure(root: string, children: string[]): Rig {
  const parts: Part[] = children.map((name, i) => ({
    name,
    parent: root,
    pin: [0.5, 0],
    attach: [(i + 1) / (children.length + 1), 0.75],
    rest: 0,
    far: i % 2 === 1,
    pictures: ["link", "lit"],
  }));
  parts.push({
    name: root,
    parent: null,
    pin: [0.5, 0.5],
    attach: [0, 0],
    rest: 0,
    far: false,
    pictures: ["panel"],
  });
  const angles = (angle: number) =>
    Object.fromEntries(parts.map((p) => [p.name, p.parent === null ? 0 : p.far ? -angle : angle]));
  return {
    height: 70,
    images: { panel: "panel.png", link: "link.png", lit: "lit.png" },
    parts,
    cycles: {
      gesture: { travels: false, moments: [{ angles: angles(60), height: 50 }] },
      ...(children.length > 1
        ? {
            walk: {
              travels: true,
              moments: [-30, 30].map((a, i) => ({
                angles: angles(a),
                contact: { part: children[i]!, pin: [0.5, 1] },
              })),
            },
          }
        : {}),
    },
  };
}
test("the exported player and walk page use the same trees with any number of legs", () => {
  for (const rig of [
    figure("long-coat", ["boot", "other"]),
    figure("machine", ["a", "b", "c", "d", "e", "f"]),
    figure("spirit", ["lantern"]),
  ]) {
    const instance = player.createPlayer(rig, images);
    assert.deepEqual(
      instance.pose().map((p) => p.name),
      rig.parts.map((p) => p.name),
    );
    const scene = walkingFigure(player, rig, images);
    const current = scene(3);
    assert.ok(Number.isFinite(current.radius));
    if (!rig.cycles.walk) {
      const painted: unknown[] = [];
      current.draw(
        {
          save() {},
          restore() {},
          scale() {},
          translate() {},
          transform() {},
          drawImage(image) {
            painted.push(image);
          },
        },
        100,
        1,
      );
      assert.deepEqual(painted, [images.link, images.panel]);
      assert.equal(instance.pose({ lantern: "lit" })[0]!.picture, "lit");
    }
  }
});
test("a planted pin holds through varying speed and a transition starts at the last frame", () => {
  const rig = figure("frame", ["first", "second"]);
  const instance = player.createPlayer(rig, images);
  instance.play("walk");
  const pin = () => {
    const { x, y, angle } = instance.pose()[0]!;
    return [
      x - 50 * Math.sin((angle * Math.PI) / 180),
      y + 50 * Math.cos((angle * Math.PI) / 180),
    ].map((v) => Math.round(v * 1e8) / 1e8);
  };
  const initial = pin();
  assert.equal(initial[1], 0);
  for (const speed of [0.5, 2, 1]) {
    instance.advance(0.1, speed);
    assert.deepEqual(pin(), initial);
  }
  const before = instance.pose();
  instance.play("gesture", 2);
  assert.deepEqual(instance.pose(), before);
  instance.advance(1);
  assert.equal(instance.pose()[0]!.angle, (before[0]!.angle + 60) / 2);
  instance.advance(5);
  assert.equal(instance.pose()[0]!.angle, 60);
  assert.equal(instance.pose()[0]!.x, before[0]!.x);
});
test("a flight is one arc from leaving to landing and a non-advancing cycle fails by name", () => {
  const rig = figure("frame", ["first", "second"]);
  const cycle = rig.cycles.walk!;
  cycle.moments[1]!.contact = null;
  cycle.moments[1]!.rise = 9;
  player.validate(rig, images);
  const height = (phase: number) => -player.pose(rig, images, "walk", phase).at(-1)!.y;
  const ground = height(0);
  assert.ok(Math.abs(height(0.5 - 1e-9) - height(0.5)) < 1e-6, "no step as the foot leaves");
  assert.ok(Math.abs(height(1 - 1e-9) - ground) < 1e-6, "no step as it lands");
  assert.ok(Math.abs(height(0.75) - (height(0.5) + ground) / 2 - 9) < 1e-6);
  cycle.moments[1]!.rise = -1;
  assert.throws(() => player.validate(rig, images));
  cycle.moments[1]!.rise = 9;
  assert.equal(Math.round(player.stride(rig, images, "walk")), 100);
  const instance = player.createPlayer(rig, images);
  instance.play("walk");
  for (const [dt, x] of [
    [0.5, 50],
    [0.25, 75],
    [0.25, 100],
  ] as const) {
    instance.advance(dt);
    assert.equal(Math.round(instance.pose().at(-1)!.x), x);
  }
  cycle.moments.reverse();
  cycle.moments[0]!.contact = { part: "first", pin: [0.5, 1] };
  assert.throws(() => player.validate(rig, images), { cycle: "walk" });
});

test("a running body follows one smooth path while the standing leg keeps its foot planted", () => {
  const limb = (name: string, parent: string, far: boolean): Part => ({
    name,
    parent,
    pin: [0.5, 0],
    attach: parent === "trunk" ? [0.5, 0.9] : [0.5, 1],
    rest: 0,
    far,
    pictures: ["link"],
  });
  const leg = (side: string) => ["thigh", "shin", "foot"].map((name) => side + name);
  const parts = ["far_", "near_"].flatMap((side) =>
    leg(side).map((name, i) => limb(name, i ? leg(side)[i - 1]! : "trunk", side === "far_")),
  );
  const root = figure("trunk", []).parts[0]!;
  const gait = [
    [-25, 16, 9],
    [-19, 46, -27],
    [13, 27, -40],
    [30, 22, -52],
    [17, 74, -91],
    [-13, 115, -102],
    [-39, 97, -58],
    [-35, 40, -5],
  ];
  const rig: Rig = {
    height: 180,
    images: { panel: "panel.png", link: "link.png" },
    parts: [...parts, root],
    cycles: {
      run: {
        travels: true,
        moments: gait.map((_, i) => ({
          angles: Object.fromEntries([
            ["trunk", 0],
            ...leg("near_").map((name, j) => [name, gait[i]![j]!]),
            ...leg("far_").map((name, j) => [name, gait[(i + 4) % 8]![j]!]),
          ]),
          ...(i % 4 < 2
            ? {
                contact: {
                  part: i < 4 ? "near_foot" : "far_foot",
                  pin: [0.5, 1] as [number, number],
                },
              }
            : { contact: null, rise: 6 }),
        })),
      },
    },
  };
  player.validate(rig, images);
  const at = (phase: number) => player.pose(rig, images, "run", phase);
  const sole = (phase: number) => {
    const foot = at(phase).find((p) => p.name === "near_foot")!;
    const a = (foot.angle * Math.PI) / 180;
    return [foot.x - 50 * Math.sin(a), foot.y + 50 * Math.cos(a)];
  };
  for (const start of [0, 1 / 8])
    for (const t of [0.03, 0.06, 0.09])
      sole(start + t).forEach((v, i) => assert.ok(Math.abs(v - sole(start)[i]!) < 1e-6));
  const height = (phase: number) => -at(phase).at(-1)!.y;
  const heights = Array.from({ length: 96 }, (_, i) => height(i / 96));
  const turns = heights.filter((h, i) => {
    const before = heights.at(i - 1)!,
      after = heights[(i + 1) % 96]!;
    return (h - before) * (after - h) < 0;
  });
  assert.equal(turns.length, 4, "one low and one high for each of the two steps");

  // Where the weight rolls from heel to toe, the two disagree on the body's height.
  const roll = rig.cycles.run!;
  const pin = (i: number): [number, number] => [i % 4 < 2 ? 0 : 1, 1];
  for (const [i, moment] of roll.moments.entries()) {
    moment.contact = { part: i < 4 ? "near_foot" : "far_foot", pin: pin(i) };
    delete moment.rise;
  }
  const planted = () => {
    for (let i = 0; i < 8; i++) {
      const edge = i / 8;
      assert.ok(Math.abs(height((edge + 1 - 1e-9) % 1) - height(edge)) < 1e-4, "no step at " + i);
      const across = (pin(i)[0] - 0.5) * images.link!.width;
      const [start, ...later] = [0, 0.04, 0.08, 0.12].map((t) => {
        const foot = at(edge + t).find((p) => p.name === (i < 4 ? "near_foot" : "far_foot"))!;
        const a = (foot.angle * Math.PI) / 180;
        return {
          x: foot.x + across * Math.cos(a) - images.link!.height * Math.sin(a),
          y: foot.y + across * Math.sin(a) + images.link!.height * Math.cos(a),
        };
      });
      for (const point of [start!, ...later]) {
        assert.ok(Math.abs(point.y) < 1e-6, "floats " + i);
        assert.ok(Math.abs(point.x - start!.x) < 1e-6, "slides " + i);
      }
    }
  };
  const swing = (i: number, side: string, thigh: number) =>
    Object.assign(roll.moments[i]!.angles, {
      [side + "thigh"]: thigh,
      [side + "shin"]: 0,
      [side + "foot"]: -thigh,
    });
  // A straight trailing leg has nothing left to reach further with.
  swing(4, "near_", 40);
  swing(0, "far_", 40);
  planted();
  // Straight legs at very different angles carry the smooth path out of reach.
  for (let i = 0; i < 8; i++) {
    const thigh = [-30, -60, 30, 60][i % 4]!;
    swing(i, "near_", i < 4 ? thigh : -thigh);
    swing(i, "far_", i < 4 ? -thigh : thigh);
  }
  planted();
});

test("alternative crops use the first picture's joint frame", () => {
  const rig = figure("frame", ["arm"]);
  const parts = { ...images, lit: { width: 100, height: 190 } };
  rig.parts[0]!.pin = [0.5, 0.1];
  const origins: number[][] = [];
  const draw = () =>
    player.createPlayer(rig, parts).draw(
      {
        save() {},
        restore() {},
        transform() {},
        drawImage(image, x, y) {
          if (image === parts.lit) origins.push([x, y]);
        },
      },
      { arm: "lit" },
    );
  draw();
  rig.parts[0]!.offsets = { lit: [-30, -2] };
  draw();
  assert.deepEqual(origins, [
    [-5, -5],
    [-35, -7],
  ]);
});

test("size changes child anchors and travel without multiplying child size", () => {
  const rig = figure("frame", ["first", "second"]);
  rig.parts[2]!.size = 2;
  rig.parts[0]!.size = 0.5;
  const instance = player.createPlayer(rig, images);
  assert.equal(instance.pose()[0]!.y, -30);
  assert.equal(Math.round(player.stride(rig, images, "walk")), 75);
  const scales: number[] = [];
  player.render(
    {
      save() {},
      restore() {},
      drawImage() {},
      transform(a) {
        scales.push(a);
      },
    },
    rig,
    images,
    [instance.pose()[0]!],
  );
  assert.deepEqual(scales, [0.5]);
  rig.parts[0]!.size = 0;
  assert.throws(() => player.validate(rig, images));
});
