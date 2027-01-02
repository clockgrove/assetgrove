import assert from "node:assert/strict";
import test from "node:test";
import { createRaster } from "../../src/image/raster.ts";
import { type Part, pose, type Rig, validate } from "../../src/puppet/runtime.ts";
import { carryStance } from "../../src/puppet/stance.ts";

function walker() {
  const parts = { link: createRaster(30, 50), sole: createRaster(24, 8) };
  const part = (name: string, parent: string | null, picture = "link"): Part => ({
    name,
    parent,
    pictures: [picture],
    rest: 0,
    far: name.startsWith("b"),
    pin: [0.5, 0],
    attach: [0.5, 1],
  });
  const sides = ["a", "b"];
  const swing = [-22, -15, -5, 5, 15, 8, -15, -26];
  const bend = [7, 15, 9, 5, 7, 31, 58, 28];
  const rig: Rig = {
    height: 158,
    images: { link: "link.png", sole: "sole.png" },
    parts: [
      part("back", null),
      ...sides.flatMap((s) => [
        part(s + "1", "back"),
        part(s + "2", s + "1"),
        part(s + "3", s + "2", "sole"),
      ]),
    ],
    cycles: {
      walk: {
        travels: true,
        moments: swing.map((_, i) => {
          const lean = [-2, 0, 2, 0][i % 4]! + 3;
          const angles: Record<string, number> = { back: lean };
          for (const [j, s] of sides.entries()) {
            const k = (i + j * 4) % 8;
            angles[s + "1"] = swing[k]! - lean;
            angles[s + "2"] = bend[k]!;
            angles[s + "3"] = -swing[k]! - bend[k]!;
          }
          return { angles, contact: { part: i < 4 ? "a3" : "b3", pin: [0.5, 1] } };
        }),
      },
    },
  };
  validate(rig, parts);
  const fitted = structuredClone(rig);
  fitted.parts[0]!.rest = 11;
  for (const p of fitted.parts) {
    if (p.name.endsWith("1")) p.size = 1.15;
    if (p.name.endsWith("2")) {
      p.attach = [0.3, 0.95];
      p.rest = -12;
    }
  }
  return { rig, fitted, parts };
}

test("a fitted walk rocks around its new lean and holds each step through the handover", () => {
  const { rig, fitted, parts } = walker();
  assert.ok(carryStance(rig, fitted, parts));
  validate(fitted, parts);
  assert.ok(fitted.height > rig.height);
  const at = (t: number) => pose(fitted, parts, "walk", t);
  for (const [i, m] of fitted.cycles.walk!.moments.entries()) {
    assert.equal(at(i / 8)[0]!.angle, 11 + [-2, 0, 2, 0][i % 4]!);
    assert.ok(Math.abs(at(i / 8)[0]!.y - at(i / 8 - 1e-8)[0]!.y) < 1e-4);
    const side = m.contact!.part[0]!;
    let planted: number | undefined;
    for (let j = 0; j < 8; j++) {
      const layers = at((i + j / 8) / 8);
      const layer = (n: number) => layers.find((p) => p.name === side + n)!;
      const hip = layer(1),
        knee = layer(2),
        foot = layer(3);
      assert.ok(
        (knee.x - hip.x) * (foot.y - knee.y) - (knee.y - hip.y) * (foot.x - knee.x) >= -1e-5,
      );
      assert.ok(Math.abs(foot.angle) < 1e-6);
      assert.ok(Math.abs(foot.y + 8) < 1e-6);
      planted ??= foot.x;
      assert.ok(Math.abs(foot.x - planted) < 1e-6);
    }
  }
});

test("a fitted running stride keeps the rise between takeoff and landing", () => {
  const { rig, fitted, parts } = walker();
  for (const r of [rig, fitted]) {
    r.cycles.run = r.cycles.walk!;
    delete r.cycles.walk;
    for (const i of [3, 7]) {
      const moment = r.cycles.run.moments[i]!;
      moment.contact = null;
      moment.rise = 9;
    }
  }
  assert.ok(carryStance(rig, fitted, parts));
  validate(fitted, parts);
  const height = (i: number) => -pose(fitted, parts, "run", i / 8)[0]!.y;
  for (const i of [3, 7])
    assert.ok(Math.abs(height(i + 0.5) - (height(i) + height(i + 1)) / 2 - 9) < 1e-6);
});

test("unplanted motion keeps its bend and follows standing foot height", () => {
  const { rig, parts } = walker();
  for (const image of Object.values(parts)) image.data.fill(255);
  const moments = rig.cycles.walk!.moments;
  for (const m of moments) {
    delete m.contact;
    m.height = rig.height;
  }
  rig.cycles.walk!.travels = false;
  const next = structuredClone(rig);
  next.parts[1]!.size = 1.2;
  next.parts[5]!.rest = 2;
  assert.ok(carryStance(rig, next, parts));
  assert.equal(next.height, 168);
  for (const [i, m] of next.cycles.walk!.moments.entries()) {
    assert.equal(m.height, 168);
    assert.equal(m.angles.b2, moments[i]!.angles.b2! + 2);
  }
});
