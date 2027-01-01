import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster } from "../../src/image/raster.ts";
import { measure, checks } from "../../src/puppet/measure.ts";

function solid(w: number, h: number) {
  const image = createRaster(w, h);
  image.data.fill(255);
  return image;
}
function capsule(height: number) {
  const image = solid(10, height);
  for (let x = 0; x < 10; x++)
    for (let y = 0; y < height; y++) {
      if (Math.hypot(x + 0.5 - 5, Math.max(0, 5 - y - 0.5, y + 0.5 - (height - 5))) > 5)
        image.data[(y * 10 + x) * 4 + 3] = 0;
    }
  return image;
}
function puppet() {
  const parts = {
    body: solid(40, 100),
    head: solid(40, 40),
    open: solid(40, 40),
    held: solid(10, 10),
    arm: capsule(60),
    forearm: capsule(60),
    thigh: capsule(60),
    shin: capsule(60),
  };
  const joints = {
    neck: { x: 24, y: 4 },
    shoulder: { x: 14, y: 20 },
    farShoulder: { x: 22, y: 20 },
    hip: { x: 20, y: 80 },
    head: { x: 20, y: 40 },
  };
  const { rig } = measure(parts, joints, joints);
  return { rig, parts };
}
test("round caps determine the pins, joint differences over eight percent are flagged and long arms bounded", () => {
  const {
    rig: { joints },
    parts,
  } = puppet();
  parts.arm = capsule(100);
  const { rig, warnings } = measure(parts, joints, {
    ...joints,
    hip: { x: 30, y: 80 },
    neck: { x: 32, y: 4 },
  });
  assert.deepEqual(rig.pins.arm, { top: { x: 5, y: 5 }, bottom: { x: 5, y: 95 } });
  assert.equal(rig.joints.hip.x, 25);
  assert.equal(rig.joints.neck.x, 28);
  assert.equal(warnings.length, 1);
  assert.ok(rig.lengths.arm < 90);
  assert.deepEqual(checks(rig, parts, solid(80, 220), 0.4), []);
});
const cases: Record<string, (p: ReturnType<typeof puppet>) => void> = {
  sound: () => {},
  leg: ({ rig }) => {
    rig.joints.hip.y = 28;
    rig.lengths.arm = 20;
    rig.lengths.forearm = 20;
  },
  hand: ({ rig }) => {
    rig.lengths.arm = 56;
  },
  shoulders: ({ rig }) => {
    rig.joints.farShoulder.y -= 6;
  },
  "shoulder-back": ({ rig }) => {
    rig.joints.shoulder.x = 23;
  },
  collar: ({ rig }) => {
    rig.joints.neck.y = -1;
  },
  body: ({ parts }) => {
    parts.body.data[(40 * 60 + 10) * 4 + 3] = 0;
  },
  face: ({ parts }) => {
    parts.held = solid(60, 160);
  },
};
for (const [name, alter] of Object.entries(cases)) {
  test(`puppet checks: ${name}`, () => {
    const p = puppet();
    alter(p);
    const faults = checks(p.rig, p.parts, solid(80, 220), 0.4);
    assert.deepEqual(
      faults.map((f) => f.name),
      name === "sound" ? [] : [name],
    );
    for (const f of faults) assert.ok(f.part && Number.isFinite(f.value));
  });
}

test("puppet checks a sloping collar across the neck stump", () => {
  const { rig, parts } = puppet();
  for (let x = 0; x < 40; x++) {
    if (x < 13 || x > 26) for (let y = 30; y < 40; y++) parts.head.data[(40 * y + x) * 4 + 3] = 0;
    for (let y = 0; y < 4 + x - 24; y++) parts.body.data[(40 * y + x) * 4 + 3] = 0;
  }
  assert.deepEqual(checks(rig, parts, solid(80, 220), 0.4), [
    { name: "collar", part: "neck", value: 6 },
  ]);
});

test("shoulder estimates within five percent of the torso agree", () => {
  const { rig, parts } = puppet();
  for (const [near, far] of [
    [0.223, 0.185],
    [0.372, 0.334],
    [0.24, 0.205],
    [0.31, 0.34],
    [0.25, 0.3],
    [0.25, 0.301],
  ] as const) {
    rig.joints.shoulder.y = near * parts.body.height;
    rig.joints.farShoulder.y = far * parts.body.height;
    assert.equal(
      checks(rig, parts, solid(80, 220), 0.4).some((f) => f.name === "shoulders"),
      far === 0.301,
    );
  }
});
