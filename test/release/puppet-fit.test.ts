import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "../../src/image/raster.ts";
import { checks, measure } from "../../src/puppet/measure.ts";
import { layers } from "../../src/puppet/runtime.ts";
import { cut, readPins } from "../../src/puppet/stage.ts";
import { resolveStyle } from "../../src/style.ts";
import script from "../fixtures/puppet-script.ts";

test("standing fit undoes a third of extra leg scale on the painted sheet", () => {
  const parts = cut(decodeImage(script.image().images[0]!.bytes), resolveStyle(undefined), true);
  const { joints } = readPins(script.vision({ model: "one" }).text, parts);
  // Hip to sole is 105 sheet pixels for 78.75 approved. The coat covers 20.
  const approved = {
    head: 41.25 / 200,
    legs: 58.75 / 200,
    bodyWidth: 40 / 200,
    legWidth: 7.5 / 200,
  };
  const { rig } = measure(parts, joints, joints, undefined, approved);
  const pose = layers(rig, parts);
  const layer = (key: string) => pose.find((l) => l.part === key && !l.far)!;
  assert.equal(layer("head").y, -41.25);
  assert.equal(layer("body").scale, 1);
  assert.equal(layer("thigh").scale, 0.75);
  assert.equal(layer("shin").scale, 0.75);
  assert.equal(layer("shin").y + parts.shin.height * layer("shin").scale, 158.75);
  assert.deepEqual(checks(rig, parts, parts.body, approved.legs), []);
  for (const ratio of [0.899, 0.9, 1.1, 1.101]) {
    rig.approved = {
      ...approved,
      bodyWidth: approved.bodyWidth / ratio,
      legWidth: approved.legWidth / ratio,
    };
    assert.deepEqual(
      checks(rig, parts, parts.body, approved.legs)
        .filter((f) => f.name === "proportion")
        .map((f) => f.part),
      ratio < 0.9 || ratio > 1.1 ? ["body", "legs"] : [],
    );
  }
});
