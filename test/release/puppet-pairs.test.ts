import assert from "node:assert/strict";
import { test } from "node:test";
import type { Rig } from "../../src/puppet/runtime.ts";
import { castPlanning } from "../../src/puppet/stage.ts";
import { plan } from "../fixtures/painted-script.ts";

type Lists = Record<string, string[]>;
const pin: [number, number] = [0.5, 0.5];
const joint = { pin, attach: pin, rest: 0, far: false, parent: "body" };
function template(lists: Lists): Rig {
  const [root] = Object.keys(lists);
  const parts = Object.entries(lists).map(([name, pictures], i) => ({
    ...joint,
    name,
    pictures,
    far: name.startsWith("far_"),
    parent: i ? root! : null,
  }));
  const ids = Object.values(lists).flat();
  const images = Object.fromEntries(ids.map((id) => [id, id + ".png"]));
  return { parts, images, height: 24, cycles: {} };
}

function cast(rig: Rig, lists: Lists, appearance = "different") {
  const comparison = { appearance, outer: "back", inner: "palm" };
  const data = plan(
    Object.entries(lists).map(([name, ids]) => ({
      name,
      pictures: Object.fromEntries(ids.map((id) => [id, id])),
    })),
  );
  for (const part of data.parts) {
    if (part.name.startsWith("far_")) {
      part.side = "far";
      for (const pic of part.pictures) pic.nearPicture = rig.nearPictures?.[pic.name] ?? null;
    } else Object.assign(part, { side: "near", comparison });
  }
  return castPlanning(rig).parse({ ...data, add: [], remove: [] }).rig;
}

test("a partially shared cast hand keeps its resting state and fist offset in either order", () => {
  const rig = template({ hand: ["open", "fist"], far_hand: ["open", "far_fist"] });
  rig.parts[1]!.offsets = { far_fist: [3, 4] };
  for (const hand of [
    ["fist", "open"],
    ["open", "fist"],
  ]) {
    const result = cast(rig, { hand, far_hand: ["far_fist"] });
    const copy = result.parts[1]!;
    assert.deepEqual(copy.pictures, ["far_open", "far_fist"]);
    assert.deepEqual(copy.offsets, { far_fist: [3, 4] });
    assert.deepEqual(result.nearPictures, { far_open: "open", far_fist: "fist" });
  }
});

test("a recast keeps a conventionally named extra state independent", () => {
  const hand = ["hand"];
  for (const appearance of ["different", "same"]) {
    const first = cast(template({ hand, far_hand: ["far_hand"] }), { hand }, appearance);
    const far_hand = [...Object.keys(first.nearPictures ?? {}), "far_hand"];
    const next = cast(first, { hand, far_hand }, appearance);
    const rest = appearance === "same" ? "hand" : "far_hand_2";
    assert.deepEqual(next.parts[1]!.pictures, [rest, "far_hand"]);
    assert.deepEqual(next.nearPictures, first.nearPictures);
  }
});

test("overlapping wheel lists preserve both rear states", () => {
  const wheel = ["wheel"],
    rear = ["wheel", "flat"];
  const rig = template({ wheel, rear, far_wheel: wheel, far_rear: rear });
  const lists = { wheel, rear: ["flat"] };
  const split = cast(rig, lists);
  assert.deepEqual(split.parts[3]!.pictures, ["far_wheel", "far_flat"]);
  for (const source of [rig, split])
    assert.deepEqual(cast(source, lists, "same").parts[3]!.pictures, rear);
});

test("a far joint spanning disjoint lists follows near rig order", () => {
  const rig = template({ wheel: ["wheel"], rear: ["flat"], far_rear: ["wheel", "flat"] });
  const split = cast(rig, { rear: ["flat"], wheel: ["wheel"] });
  assert.deepEqual(split.parts[2]!.pictures, ["far_wheel", "far_flat"]);
});

test("a cast can drop or replace a removed hand's picture link", () => {
  const source = template({ body: ["body"], hand: ["hand"], far_hand: ["far_hand"] });
  source.nearPictures = { far_hand: "hand" };
  const schema = castPlanning(source);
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
    assert.deepEqual(rig.nearPictures, link ? { far_hand: link } : undefined);
  }
});
