import assert from "node:assert/strict";
import { test } from "node:test";
import { castPlanning } from "../../src/puppet/stage.ts";
import { plan } from "../fixtures/painted-script.ts";

test("a cast can drop or replace a removed hand's picture link", () => {
  const pin: [number, number] = [0.5, 0.5];
  const joint = { pin, attach: pin, rest: 0, far: false, parent: "body" };
  const far = { ...joint, name: "far_hand", pictures: ["far_hand"], far: true };
  const parts = [
    { ...joint, name: "body", pictures: ["body"], parent: null },
    { ...joint, name: "hand", pictures: ["hand"] },
    { ...far, nearPictures: { far_hand: "hand" } },
  ];
  const images = Object.fromEntries(parts.map(({ name }) => [name, name + ".png"]));
  const schema = castPlanning({ parts, images, height: 24, cycles: {} });
  for (const link of [null, "hook"]) {
    const add = link ? [{ ...joint, name: link, after: "body", soft: false, bends: false }] : [];
    const ids = ["body", "far_hand", ...add.map((p) => p.name)];
    const data = plan(ids.map((name) => ({ name, pictures: { [name]: name } })));
    data.parts[1]!.side = "far";
    data.parts[1]!.pictures[0]!.nearPicture = link;
    if (link)
      Object.assign(data.parts[2]!, {
        side: "near",
        comparison: { appearance: "different", outer: "hook", inner: "palm" },
      });
    const { rig } = schema.parse({ ...data, add, remove: ["hand"] });
    assert.deepEqual(
      rig.parts.find((p) => p.far)?.nearPictures,
      link ? { far_hand: link } : undefined,
    );
  }
});
