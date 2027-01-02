import assert from "node:assert/strict";
import { test } from "node:test";
import type { Part } from "../../src/puppet/runtime.ts";
import { castPlanning } from "../../src/puppet/stage.ts";
import { plan } from "../fixtures/painted-script.ts";

test("a partially shared cast hand keeps its resting state and fist offset in either order", () => {
  const near: Part = {
    name: "hand",
    pictures: ["open", "fist"],
    pin: [0.5, 0.5],
    attach: [0, 0],
    far: false,
    parent: null,
    rest: 0,
  };
  const far: Part = {
    ...near,
    name: "far_hand",
    parent: "hand",
    far: true,
    pictures: ["open", "far_fist"],
    offsets: { far_fist: [3, 4] },
  };
  const images = { open: "open.png", fist: "fist.png", far_fist: "far_fist.png" };
  const schema = castPlanning({ parts: [near, far], images, height: 24, cycles: {} });
  for (const order of [
    ["fist", "open"],
    ["open", "fist"],
  ]) {
    const data = plan([
      { name: "hand", pictures: Object.fromEntries(order.map((k) => [k, k])) },
      { name: "far_hand", pictures: { far_fist: "closed" } },
    ]);
    Object.assign(data.parts[0]!, {
      side: "near",
      comparison: { appearance: "different", outer: "back", inner: "palm" },
    });
    data.parts[1]!.side = "far";
    const { rig } = schema.parse({ ...data, add: [], remove: [] });
    const copy = rig.parts[1]!;
    assert.deepEqual(copy.pictures, ["far_open", "far_fist"]);
    assert.deepEqual(copy.offsets, { far_fist: [3, 4] });
    assert.deepEqual(copy.nearPictures, { far_open: "open", far_fist: "fist" });
  }
});
