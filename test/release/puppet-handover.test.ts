import assert from "node:assert/strict";
import test from "node:test";
import { createRaster } from "../../src/image/raster.ts";
import { corrected } from "../../src/puppet/correction.ts";
import { type Part, pose, type Rig, validate } from "../../src/puppet/runtime.ts";
import { carryStance } from "../../src/puppet/stance.ts";

const gait = [
  [-21.6, 18, 3.6, -3.2],
  [-16.8, 17.2, 8.4, -7],
  [-12.8, 12.4, 0.6, -8],
  [-8, 7.6, -11.4, 1],
  [-2.4, 2.8, -15.6, 12],
  [2.4, -1, -10.8, 11.2],
  [-5.4, -2, -6.8, 6.4],
  [-17.4, 7, -2, 1.6],
];

function walk(four: boolean, mirror: boolean) {
  const parts = {
    body: createRaster(160, 150),
    leg: createRaster(30, 100),
    foot: createRaster(32, 10),
  };
  const rig: Rig = {
    height: 90,
    images: { body: "body.png", leg: "leg.png", foot: "foot.png" },
    parts: [],
    cycles: {},
  };
  const x = (v: number) => (mirror ? 1 - v : v);
  const sign = mirror ? -1 : 1;
  function add(
    name: string,
    parent: string | null,
    image: string,
    pin: Part["pin"],
    attach: Part["pin"],
    rest: number,
  ) {
    rig.parts.push({
      name,
      parent,
      pictures: [image],
      pin: [x(pin[0]), pin[1]],
      attach: [x(attach[0]), attach[1]],
      rest: sign * rest,
      far: name.startsWith("far"),
    });
  }
  add("body", null, "body", [0.5, 0.5], [0, 0], 0);
  const pairs = four ? ["hind", "fore"] : ["hind"];
  for (const pair of pairs) {
    const dx = pair === "hind" ? 0 : 0.5;
    add(pair + "leg", "body", "leg", [0.55, 0.22], [0.3 + dx, 0.508], -4);
    add(pair + "foot", pair + "leg", "foot", [0.16, 0.25], [0.3, 0.93], 4);
    add("far_" + pair + "leg", "body", "leg", [0.53, 0.15], [0.2 + dx, 0.46], 0);
    add("far_" + pair + "foot", "far_" + pair + "leg", "foot", [0.16, 0.25], [0.34, 0.94], 0);
  }
  rig.cycles.walk = {
    travels: true,
    moments: pairs.flatMap((pair) =>
      gait.map((_, i) => {
        const row = gait[mirror ? (8 - i) % 8 : i]!;
        const j = mirror ? 7 - i : i;
        const angles: Record<string, number> = { body: 0 };
        for (const [k, p] of rig.parts.slice(1).entries()) angles[p.name] = sign * row[k % 4]!;
        return {
          angles,
          contact: {
            part: (j >= 1 && j <= 4 ? "" : "far_") + pair + "foot",
            pin: [x(0.3), 0.97] as Part["pin"],
          },
        };
      }),
    ),
  };
  if (four) {
    add("chest", "body", "body", [0.5, 0.5], [0.5, 0.5], 0);
    for (const p of rig.parts) if (p.name.endsWith("foreleg")) p.parent = "chest";
    for (const m of rig.cycles.walk.moments) m.angles.chest = 0;
  }
  validate(rig, parts);
  const fitted = structuredClone(rig);
  for (const p of fitted.parts) if (p.name.endsWith("leg") && !p.far) p.size = 1.06;
  return { rig, fitted, parts };
}

test("short legs keep pitch and ground contact through both handovers in either direction", () => {
  for (const four of [false, true])
    for (const mirror of [false, true]) {
      const { rig, fitted, parts } = walk(four, mirror);
      assert.ok(carryStance(rig, fitted, parts));
      validate(fitted, parts);
      const moments = fitted.cycles.walk!.moments;
      const at = (i: number) => pose(fitted, parts, "walk", i / moments.length);
      if (!mirror)
        assert.deepEqual(
          [1, 5].map((i) => moments[i]!.angles.hindfoot),
          [17.2, -1],
        );
      // Relative to its fixed body attachment, the near hip takes half
      // its handover displacement halfway through the adjacent interval.
      if (!mirror) {
        const lift = (i: number) => {
          const layers = at(i);
          if (four) assert.equal(layers.at(-1)!.y, layers[0]!.y);
          return layers.find((p) => p.name === "hindleg")!.y - layers[0]!.y - 150 * (0.508 - 0.5);
        };
        assert.ok(Math.abs(lift(1)) > 1);
        assert.ok(Math.abs(lift(1.5) - lift(1) / 2) < 1e-6);
        assert.ok(Math.abs(lift(2)) < 1e-6);
      }
      for (const [i, m] of moments.entries()) {
        const layers = at(i);
        if (four) assert.equal(layers.at(-1)!.y, layers[0]!.y);
        for (const p of fitted.parts.filter((p) => p.name.endsWith("foot"))) {
          const expected = rig.cycles.walk!.moments[i]!.angles;
          assert.equal(
            m.angles[p.name],
            expected[p.name],
            JSON.stringify([i, p.name, m.angles[p.name], expected[p.name]]),
          );
          assert.equal(
            layers.find((l) => l.name === p.name)!.angle,
            expected[p.name]! + expected[p.parent!]!,
          );
        }
        assert.ok(Math.abs(layers[0]!.y - at(i - 1e-8)[0]!.y) < 1e-5);
        let planted: number | undefined;
        for (let k = 0; k < 8; k++) {
          const foot = at(i + k / 8).find((l) => l.name === m.contact!.part)!;
          const a = (foot.angle * Math.PI) / 180;
          const dx = m.contact!.pin[0] * 32 + foot.left,
            dy = m.contact!.pin[1] * 10 + foot.top;
          const x = foot.x + dx * Math.cos(a) - dy * Math.sin(a);
          planted ??= x;
          assert.ok(Math.abs(x - planted) < 1e-6);
          assert.ok(Math.abs(foot.y + dx * Math.sin(a) + dy * Math.cos(a)) < 1e-6);
        }
      }
    }
});

test("a sparse correction keeps the named near foot angles at landing and lift", () => {
  const { rig, fitted, parts } = walk(false, false);
  const moments: Record<string, { angles: Record<string, number> }> = {
    1: { angles: { hindfoot: 23.2 } },
    5: { angles: { hindfoot: 5 } },
  };
  fitted.parts.find((p) => p.name === "hindfoot")!.attach[0] += 0.05;
  const next = corrected(fitted, { cycles: { walk: { moments } } }, ["walk"], false);
  assert.ok(carryStance(rig, next, parts, parts, { moment: (_, i) => moments[i] }));
  assert.deepEqual(
    [1, 5].map((i) => next.cycles.walk!.moments[i]!.angles.hindfoot),
    [23.2, 5],
  );
});

test("a large reach error cannot lift the hips off their attachments", () => {
  const { rig, fitted, parts } = walk(false, false);
  fitted.parts[1]!.attach[1] -= 0.3;
  assert.equal(carryStance(rig, fitted, parts), false);
  const layers = pose(fitted, parts, "walk", 1 / 8);
  const attach = 150 * (fitted.parts[1]!.attach[1] - 0.5);
  assert.ok(Math.abs(layers[1]!.y - layers[0]!.y - attach) < 1e-6);
});
