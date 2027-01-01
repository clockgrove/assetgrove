import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster } from "../../src/image/raster.ts";
import { transform } from "../../src/puppet/geometry.ts";
import { measure, soleProfile } from "../../src/puppet/measure.ts";
import { browserSource, layers, type Point, type Layer } from "../../src/puppet/runtime.ts";

function correlation(a: number[], b: number[]) {
  const center = (v: number[]) => {
    const mean = v.reduce((s, x) => s + x) / v.length;
    return v.map((x) => x - mean);
  };
  const dot = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * y[i]!, 0);
  const x = center(a),
    y = center(b);
  return dot(x, y) / Math.sqrt(dot(x, x) * dot(y, y));
}

test("review and exported dog walk roll the painted paws through the measured stride", async () => {
  const player = await import(
    "data:text/javascript;base64," + Buffer.from(browserSource()).toString("base64")
  );
  for (const [height, thigh, heel, toe] of [
    [80, 40, 6, 12],
    [160, 80, 6, 12],
    [80, 65, 5, 10],
  ] as const) {
    const ground = 200;
    const hip = { x: 40, y: ground - height },
      shoulder = { x: 180, y: ground - (height === 80 ? 60 : 160) };
    const far = { x: 100, y: 0 };
    const leg = (root: Point, bend: number) => {
      const mid = { x: root.x + bend, y: root === hip ? root.y + thigh : (ground + root.y) / 2 };
      const end = { x: root.x, y: ground - 4 };
      const image = createRaster(220, ground);
      for (let y = root.y - 8; y < ground; y++)
        for (let x = root.x - heel; x < root.x + (y >= ground - 8 ? toe : 6); x++)
          image.data[4 * (y * image.width + x) + 3] = 255;
      return { mid, end, image };
    };
    const hind = leg(hip, height === 80 ? 0 : 5),
      front = leg(shoulder, height === 80 ? 0 : -5);
    const body = createRaster(220, ground);
    const { rig, parts } = measure(
      { arm: front.image, thigh: hind.image, head: body, body, tail: body, open: body },
      {
        hip,
        shoulder,
        farHip: far,
        farShoulder: far,
        neck: shoulder,
        tail: hip,
        knee: hind.mid,
        foot: hind.end,
        elbow: front.mid,
        hand: front.end,
      },
    );
    assert.ok(Math.abs(rig.stride / height - 1.3) <= 0.065);
    const exported = JSON.parse(JSON.stringify(rig));
    const frames = Array.from({ length: 165 }, (_, i) => {
      const distance = (rig.stride * i) / 100;
      const pose: Layer[] = player.layers(exported, parts, distance);
      assert.deepEqual(pose, layers(rig, parts, distance));
      assert.ok(Math.abs(pose.find((l) => l.part === "body")!.x - distance) < 1e-8);
      return pose;
    });
    const back = frames.slice(0, 100).map((p) => p.find((l) => l.part === "body")!.y);
    assert.ok(Math.min(...back) >= 0 && Math.max(...back) <= 0.12 * height);
    assert.ok(Math.max(...back) - Math.min(...back) <= 0.05 * height);
    assert.equal(
      back.filter((v, i) => v > back[(i + 99) % 100]! && v >= back[(i + 1) % 100]!).length,
      2,
    );
    for (const distant of [false, true]) {
      let hindLift = 0;
      for (const fore of [false, true]) {
        const upper = fore ? "arm" : "thigh",
          lower = fore ? "forearm" : "shin";
        const root = fore ? shoulder : hip;
        const beat = (distant ? 50 : 0) + (fore ? 14 : 0);
        const stance = fore ? 62 : 60;
        const sole = soleProfile(parts[lower]);
        const angles: number[] = [],
          distal: number[] = [];
        let last: Point[] = [],
          lift = 0;
        for (let i = 0; i <= 100; i++) {
          const pose = frames[beat + i]!;
          const get = (name: string) => pose.find((l) => l.part === name && l.far === distant)!;
          const a = get(upper),
            b = get(lower);
          assert.equal(a.scale, 1);
          assert.equal(b.scale, 1);
          const at = (l: Layer, p: Point) => transform(l, p.x, p.y);
          const socket = at(a, root),
            joint = at(a, rig.pins[upper].bottom),
            paw = at(b, rig.pins[lower].bottom);
          const body = pose.find((l) => l.part === "body")!;
          assert.ok(Math.abs(socket.x - body.x - root.x) <= 7.00001);
          assert.ok(Math.abs(socket.y - body.y - root.y) < 1e-6);
          if (distant) for (const l of [a, b]) assert.ok(Math.abs(l.clipY! - socket.y) < 1e-6);
          const u = Math.atan2(joint.x - socket.x, joint.y - socket.y),
            v = Math.atan2(paw.x - joint.x, paw.y - joint.y);
          assert.ok(fore ? u < v : u > v);
          if (i % 10 === 0) {
            angles.push(u);
            distal.push(v);
          }
          const points = sole.map((p) => at(b, p));
          const clearance = ground - Math.max(...points.map((p) => p.y));
          lift = Math.max(lift, clearance);
          if (i <= stance || i === 100)
            assert.ok(Math.abs(clearance) < height * 0.001, String(clearance));
          else assert.ok(clearance > 0);
          for (const [k, p] of last.entries())
            if (Math.abs(p.y - ground) < height * 0.001)
              assert.ok(Math.hypot(p.x - points[k]!.x, p.y - points[k]!.y) < height * 0.01);
          last = points;
        }
        if (fore) assert.ok(lift > hindLift);
        else hindLift = lift;
        assert.ok(
          correlation(
            angles,
            fore
              ? [13, 2, -6, -12, -17, -22, -26, -23, -10, 7, 13]
              : [37, 28, 19, 11, 4, -3, -2, 11, 27, 37, 37],
          ) >= 0.8,
        );
        assert.ok(
          correlation(
            distal,
            fore
              ? [41, 37, 29, 20, 10, -2, -18, -17, 21, 49, 41]
              : [26, 19, 10, -1, -11, -21, -35, -28, -4, 23, 26],
          ) >= 0.8,
        );
      }
    }
  }
});
