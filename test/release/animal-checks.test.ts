import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster } from "../../src/image/raster.ts";
import { checks } from "../../src/puppet/measure.ts";
import { makeRig } from "../../src/puppet/runtime.ts";

function solid(width: number, height: number) {
  const image = createRaster(width, height);
  image.data.fill(255);
  return image;
}

function animal(length: number, coat = 60) {
  const limb = () => solid(8, length + 8);
  const parts = {
    body: solid(100, coat),
    head: solid(36, 36),
    open: solid(36, 36),
    tail: solid(32, 8),
    arm: limb(),
    forearm: limb(),
    thigh: limb(),
    shin: limb(),
  };
  const pin = { top: { x: 4, y: 4 }, bottom: { x: 4, y: length + 4 } };
  const joints = {
    neck: { x: 95, y: 10 },
    head: { x: 10, y: 30 },
    tail: { x: 5, y: 10 },
    tailPin: { x: 30, y: 4 },
    shoulder: { x: 85, y: 42 },
    farShoulder: { x: 70, y: 42 },
    hip: { x: 15, y: 42 },
    farHip: { x: 30, y: 42 },
  };
  const rig = {
    ...makeRig(joints, { arm: pin, forearm: pin, thigh: pin, shin: pin }),
    quadruped: true,
  };
  const check = (fraction: number) => checks(rig, parts, solid(300, 200), fraction);
  return { joints, parts, check };
}

test("standing animals retain the visible leg proportion of the approved side", () => {
  assert.deepEqual(animal(47).check(0.5), []);
  assert.deepEqual(animal(17).check(0.2), []);
  assert.deepEqual(animal(27, 85).check(0.125), []);
  const { check } = animal(17);
  assert.deepEqual(check(0.4), []);
  assert.deepEqual(
    check(0.41).map((f) => f.name),
    ["leg"],
  );
  assert.deepEqual(
    animal(8)
      .check(0.2)
      .map((f) => f.name),
    ["leg"],
  );
});

test("a hole in the coat only shows through away from the legs", () => {
  const { parts, check } = animal(17);
  parts.body.data[(50 * 100 + 30) * 4 + 3] = 0;
  assert.deepEqual(check(0.2), []);
  parts.body.data[(50 * 100 + 45) * 4 + 3] = 0;
  assert.deepEqual(check(0.2), [{ name: "body", part: "body", value: 1 }]);
});

test("each painted foot reaches the same ground line while standing", () => {
  for (const joint of ["hip", "farHip", "shoulder", "farShoulder"] as const) {
    const { joints, check } = animal(17);
    joints[joint].y -= 1;
    assert.deepEqual(check(0.2), []);
    joints[joint].y -= 3;
    assert.deepEqual(
      check(0.2).map((f) => [f.name, f.value]),
      [["ground", 4]],
    );
  }
});

test("a detached head leaves a gap", () => {
  const { joints, check } = animal(17);
  joints.neck.x += 30;
  assert.deepEqual(check(0.2), [{ name: "gap", part: "head", value: 1 }]);
});
