import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseGlb } from "../../src/model3d/glb.ts";
import { InputError } from "../../src/errors.ts";
import { appendAnimation, clips as clipsOf, samplePose } from "../../src/model3d/scene.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";

test("appendAnimation keeps keyframe values and maps nodes by name", () => {
  const base = parseGlb(
    syntheticCharacter({
      joints: 3,
      clips: [{ name: "a", durationS: 1, loopClosed: true }],
    }),
  );
  const from = parseGlb(
    syntheticCharacter({
      joints: 3,
      clips: [{ name: "b", durationS: 2, loopClosed: false }],
    }),
  );
  // In `from` the first two joints trade places, so index and name disagree.
  const [n1, n2] = [from.json.nodes![1]!, from.json.nodes![2]!];
  [n1.name, n2.name] = [n2.name, n1.name];
  const before = base.bin.byteLength;
  appendAnimation(base, from, 0);
  assert.equal(base.bin.byteLength % 4, 0);
  assert.ok(base.bin.byteLength > before);
  assert.deepEqual(
    clipsOf(base).map((c) => [c.name, c.durationS]),
    [
      ["a", 1],
      ["b", 2],
    ],
  );
  const targets = base.json.animations![1]!.channels.map((c) => c.target.node);
  assert.deepEqual(targets, [2, 1, 3]);
  const input = base.json.animations![1]!.samplers[0]!.input;
  assert.deepEqual(base.json.accessors![input]!.max, [2]);
  const appended = samplePose(base, 1, 2);
  const original = samplePose(from, 0, 2);
  assert.deepEqual(
    appended.get(2)!.r.map((v) => Math.round(v * 1e5)),
    original.get(1)!.r.map((v) => Math.round(v * 1e5)),
  );
});

test("appendAnimation refuses a node the base does not have and leaves the base as it was", () => {
  const base = parseGlb(
    syntheticCharacter({ joints: 3, clips: [{ name: "a", durationS: 1, loopClosed: true }] }),
  );
  const from = parseGlb(
    syntheticCharacter({ joints: 3, clips: [{ name: "b", durationS: 2, loopClosed: true }] }),
  );
  from.json.nodes![2]!.name = "elbow";
  const before = base.bin.byteLength;
  assert.throws(
    () => appendAnimation(base, from, 0),
    (e) => e instanceof InputError && /animates node "elbow"/.test(e.message),
  );
  assert.equal(base.bin.byteLength, before);
  assert.equal(base.json.animations!.length, 1);
});
