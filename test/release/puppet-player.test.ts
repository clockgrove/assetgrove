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
test("a flight uses the given height and a non-advancing cycle fails by name", () => {
  const rig = figure("frame", ["first", "second"]);
  const cycle = rig.cycles.walk!;
  cycle.moments[1]!.contact = null;
  cycle.moments[1]!.height = 92;
  player.validate(rig, images);
  assert.equal(player.pose(rig, images, "walk", 0.5).at(-1)!.y, -92);
  cycle.moments.reverse();
  cycle.moments[0]!.contact = { part: "first", pin: [0.5, 1] };
  assert.throws(() => player.validate(rig, images), { cycle: "walk" });
});
