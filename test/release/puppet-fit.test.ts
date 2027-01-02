import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, sizedTo, setPixel, type Raster } from "../../src/image/raster.ts";
import { attachmentWarnings } from "../../src/puppet/attachments.ts";
import { silhouette } from "../../src/puppet/review.ts";
import { corrected } from "../../src/puppet/correction.ts";
import { finished } from "../../src/puppet/finish.ts";
import { fitStanding, jointChanges, prepareFit } from "../../src/puppet/fit.ts";
import { correctionScope } from "../../src/puppet/prompts.ts";
import { type Part, type Parts, type Rig, pose, validate } from "../../src/puppet/runtime.ts";

// Draw the reference in absolute pixel coordinates independently of the rig.
function drawing(legs: number, load = false) {
  const side = createRaster(480, 480);
  const parts: Parts<Raster> = {};
  const rig: Rig = { images: {}, height: 210, cycles: {}, parts: [] };
  function block(
    name: string,
    parent: string | null,
    x: number,
    y: number,
    w: number,
    h: number,
    color: number[],
    picture = name,
    far = false,
  ) {
    const image = createRaster(w, h);
    const rgba = [...color, 255];
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        setPixel(image, i, j, rgba);
        setPixel(side, x + i, y + j, far ? [...color.map((v) => v * 0.8), 255] : rgba);
      }
    rig.images[picture] = picture + ".png";
    parts[picture] = image;
    const above = boxes.get(parent ?? "");
    const ax = x + w / 2,
      ay = y + 12;
    const part: Part = {
      name,
      parent,
      rest: 0,
      pin: [0.5, 12 / h],
      attach: above ? [(ax - above.x) / above.w, (ay - above.y) / above.h] : [0, 0],
      pictures: [picture],
      far,
    };
    rig.parts.push(part);
    boxes.set(name, { x, y, w, h });
    return part;
  }
  const boxes = new Map<string, { x: number; y: number; w: number; h: number }>();
  const animal = legs === 4;
  const body = block("body", null, 80, 110, animal ? 260 : 120, 156, [45, 75, 155]);
  const head = block("head", "body", animal ? 280 : 100, 40, 80, 94, [190, 95, 50]);
  for (let y = 22; y < 44; y++)
    for (let x = 42; x < 74; x++) {
      const ink = [0, 0, 0, 255];
      setPixel(parts.head!, x, y, ink);
      setPixel(side, (animal ? 280 : 100) + x, 40 + y, ink);
    }
  // The head attaches at its lower end.
  head.pin[1] = 82 / 94;
  head.attach[1] = 12 / 156;
  const legParts: Part[] = [];
  for (let i = 0; i < legs; i++) {
    const x = 92 + i * (animal ? 62 : 60);
    const leg = block("leg" + i, "body", x, 238, 32, 84, [80, 160, 90], "upper", i % 2 === 1);
    legParts.push(leg);
    block("shin" + i, leg.name, x, 302, 32, 90, [120, 60, 90], "lower", i % 2 === 1);
  }
  if (load) {
    const arm = block("arm", "body", 168, 148, 172, 38, [200, 100, 65]);
    arm.pin[0] = 12 / 172;
    arm.attach[0] = 100 / 120;
    block("load", "arm", 284, 160, 76, 138, [45, 180, 155]);
    rig.cycles.swing = {
      travels: false,
      moments: [-30, 30].map((turn) => ({
        height: 210,
        angles: Object.fromEntries(rig.parts.map((p) => [p.name, p.name === "load" ? turn : 0])),
      })),
    };
  }
  function review(held: string[], change: Parameters<typeof corrected>[1], ratio?: number) {
    const fitted = new Set(held);
    const changes = jointChanges(rig, fitted, change.parts);
    const next = corrected(rig, change, Object.keys(rig.cycles), false);
    const refused: string[] = [];
    fitStanding(next, parts, Object.keys(parts), side, { fitted, ratio }, { ...changes, refused });
    return { next, refused };
  }
  return { side, rig, parts, body, head, legParts, block, review };
}

for (const [name, legs, load] of [
  ["person", 2, false],
  ["quadruped", 4, false],
  ["swinging load", 2, true],
] as const)
  test("fit shifted, turned and resized parts of a " + name, () => {
    const { side, rig, parts, head, body, legParts } = drawing(legs, load);
    body.rest = 8;
    head.attach[0] -= 0.09;
    head.size = 0.85;
    head.wide = 1.2;
    for (const leg of legParts) leg.size = 0.9;
    const match = fitStanding(rig, parts, Object.keys(parts), side);
    assert.ok("after" in match);
    assert.ok(match.after > match.before + 0.1, JSON.stringify(match));
    assert.ok(match.overlap > 0.8, JSON.stringify(match));
    assert.ok(Math.abs(rig.parts[0]!.rest) < 8);
    const fitted = rig.parts[1]!;
    assert.ok(fitted.attach[0] > head.attach[0]);
    assert.ok(fitted.size! > 0.85);
    assert.ok(fitted.wide! < 1.2);
    const sizes = rig.parts.filter((p) => p.pictures[0] === "upper").map((p) => p.size);
    assert.equal(new Set(sizes).size, 1);
    const painted = finished(rig, parts, Object.keys(parts));
    validate(rig, painted);
    if (load) {
      const swings = rig.cycles.swing!.moments;
      assert.equal(swings[1]!.angles.load! - swings[0]!.angles.load!, 60);
      for (const cycle of [null, "swing"])
        for (const phase of [0, 0.25, 0.5, 0.75]) {
          const layers = pose(rig, painted, cycle, phase);
          for (const p of rig.parts.slice(1)) {
            const above = layers.find((a) => a.name === p.parent)!;
            const layer = layers.find((a) => a.name === p.name)!;
            const a = (-above.angle * Math.PI) / 180;
            const x = (layer.x - above.x) / above.size,
              y = (layer.y - above.y) / above.size;
            const image = painted[above.picture]!;
            const u = x * Math.cos(a) - y * Math.sin(a) - above.left;
            const v = x * Math.sin(a) + y * Math.cos(a) - above.top;
            assert.ok(Math.abs(u - p.attach[0] * image.width) < 1e-6);
            assert.ok(Math.abs(v - p.attach[1] * image.height) < 1e-6);
          }
        }
    }
  });

test("a hidden piece retains its local placement", () => {
  const { side, rig, parts, body } = drawing(2);
  const back = { ...rig.parts[2]!, name: "back", far: true, rest: 10 };
  rig.parts.unshift({ ...back, pin: [0.5, 0.5], attach: [0.5, 0.5] });
  body.rest = -8;
  const match = fitStanding(rig, parts, Object.keys(parts), side);
  assert.ok("after" in match && match.after > match.before);
  assert.equal(rig.parts[0]!.rest, 10);
  assert.deepEqual(rig.parts[0]!.attach, [0.5, 0.5]);
});

test("indistinguishable ground leaves the assembly alone", () => {
  const { side, rig, parts } = drawing(2);
  side.data.fill(255);
  const before = structuredClone(rig);
  assert.deepEqual(fitStanding(rig, parts, Object.keys(parts), side), { skipped: "ground" });
  assert.deepEqual(rig, before);
});

test("colour moves an inset even when the outline is exact", () => {
  const { side, rig, parts, block } = drawing(0);
  const badge = block("badge", "body", 128, 174, 24, 24, [255, 0, 0]);
  badge.attach[0] += 0.06;
  const match = fitStanding(rig, parts, Object.keys(parts), side);
  assert.ok("after" in match && match.before < match.after);
  assert.equal(match.overlap, 1);
  assert.equal(rig.parts.at(-1)!.attach[0], 0.5);
});

for (const legs of ["two-link", "mixed", "offset", "reverse", "rolling"])
  test(`a fitted quadruped transfers weight between ${legs} legs`, () => {
    const paws = legs === "mixed" || legs === "offset" || legs === "reverse";
    const offset = legs === "offset" ? 2 : 0;
    const { rig, parts, side, body, block } = drawing(4);
    const start = 92 + offset;
    if (paws)
      for (const i of [0, 1])
        block("paw" + i, "shin" + i, start + i * 62, 368, 32, 24, [120, 60, 90], "paw", i === 1);
    const pins = legs === "rolling" ? [0.2, 0.8] : [0.5, 0.5];
    body.rest = 8;
    rig.cycles.walk = {
      travels: true,
      moments: [0, 1, 2, 3].map((i) => ({
        angles: {
          ...Object.fromEntries(rig.parts.map((p) => [p.name, 0])),
          body: [0, 3, 0, 3][i]!,
          leg0: [-12, 0, 12, 0][i]!,
          shin0: offset ? 1 : legs === "reverse" && i === 3 ? -25 : 0,
          leg3: [12, 0, -12, 0][i]!,
        },
        contact: { part: i < 2 ? (paws ? "paw0" : "shin0") : "shin3", pin: [pins[i % 2]!, 1] },
      })),
    };
    const painted = Object.keys(parts);
    const match = fitStanding(rig, parts, painted, side);
    const images = finished(rig, parts, painted);
    const y = (t: number) => pose(rig, images, "walk", t)[0]!.y;
    assert.ok("after" in match && match.after > 0.95, JSON.stringify(match));
    for (const t of [0, 0.5]) assert.ok(Math.abs(y(t) - y(t - 1e-8)) < 0.5);
    if (paws) {
      const bends = rig.cycles.walk!.moments.map((m) => m.angles.shin0!);
      const sign = legs === "reverse" ? -1 : 1;
      assert.ok(bends[0]! * sign > 0 && bends[2]! * sign > 0, JSON.stringify(bends));
    }
    if (legs === "rolling") {
      assert.ok(images.lower!.width > parts.lower!.width);
      const roll = images.lower!.width * 0.6 * Math.sin((3 * Math.PI) / 180);
      assert.ok(Math.abs(y(0.25 - 1e-8) - y(0.25) - roll) < 1e-5);
    }
    // A pre-existing handover error must not veto an unrelated head correction.
    // Roll on one foot, since a change of support now absorbs a lean.
    rig.cycles.walk!.moments[2]!.contact!.pin = [0.2, 1];
    rig.cycles.walk!.moments[3]!.contact!.pin = [0.8, 1];
    rig.cycles.walk!.moments[3]!.angles.body = 5;
    assert.ok(Math.abs(y(0.75) - y(0.75 - 1e-8)) > 0.5);
    rig.parts[1]!.rest = 8;
    const corrected = fitStanding(rig, parts, painted, side);
    assert.ok("after" in corrected && corrected.after > corrected.before);
  });

test("an uncovered child pin and supplied head leave the painted trunk free to turn", () => {
  const { rig, parts, side, body, head, block } = drawing(2);
  block("tag", "body", 120, 150, 20, 24, [50, 40, 10]);
  setPixel(parts.tag!, 10, 12, [0, 0, 0, 0]);
  head.rest = 3;
  body.rest = 8;
  fitStanding(rig, parts, ["body", "tag", "upper", "lower"], side);
  assert.equal(rig.parts[0]!.rest, 0);
  assert.deepEqual(rig.parts[1], head);
});

test("resampling the approved view preserves the rig", () => {
  for (const width of [394, 595]) {
    const { rig, parts, side } = drawing(2);
    const before = structuredClone(rig.parts);
    const scaled = sizedTo(side, { width, height: width });
    const match = fitStanding(rig, parts, Object.keys(parts), scaled);
    assert.ok("before" in match && match.before > 0.95, JSON.stringify(match));
    assert.deepEqual(rig.parts, before);
  }
});

test("a supplied head stays open to correction across fits of the painted body", () => {
  const { rig, parts, side, body, head } = drawing(0);
  head.rest = 15;
  body.rest = 8;
  const state = { fitted: new Set<string>() };
  assert.deepEqual(correctionScope(rig, state.fitted).checkGeometry, ["body", "head"]);
  for (let round = 0; round < 2; round++) {
    const match = fitStanding(rig, parts, ["body"], side, state);
    assert.ok("after" in match && match.after > match.before === (round === 0));
    assert.equal(rig.parts[1]!.rest, 15);
    assert.deepEqual(correctionScope(rig, state.fitted), {
      holdGeometry: ["body"],
      checkGeometry: ["head"],
    });
  }
});

test("a held copy prevents a partial joint resize", () => {
  for (const held of [["leg0", "leg1"], ["leg1"]]) {
    const { rig, review } = drawing(2, true);
    const edit = {
      parent: "head",
      size: 1.2,
      wide: 1.1,
      pin: [0.3, 0.4] as [number, number],
      attach: [0.6, 0.5] as [number, number],
      rest: 2,
      jointFault: "gap",
    };
    const cycles = { swing: { moments: { 0: { angles: { leg0: 40 } } } } };
    const change = { parts: { leg0: edit }, height: 180, cycles };
    const { next, refused } = review(held, change);
    assert.equal(refused.length, 1);
    for (const detail of ["leg0", "leg1", edit.jointFault]) assert.ok(refused[0]!.includes(detail));
    assert.deepEqual(next.parts, rig.parts);
    assert.equal(next.height, rig.height);
    assert.deepEqual(next.cycles, rig.cycles);
  }
});

test("a shared resize from either unfitted copy reaches both copies", () => {
  for (const name of ["leg0", "leg1"]) {
    const { review } = drawing(2);
    const other = name === "leg0" ? "leg1" : "leg0";
    const parts = { [name]: { jointFault: "gap" }, [other]: { jointFault: "gap", size: 1.6 } };
    const { next, refused } = review([name], { parts }, 1);
    assert.deepEqual(refused, []);
    for (const part of next.parts.filter((p) => p.pictures[0] === "upper"))
      assert.equal(part.size, 1.6);
  }
});

test("a named bend survives either direction of a shading change", () => {
  for (const improve of [false, true]) {
    const { body, head, review } = drawing(0);
    body.far = !improve;
    head.rest = improve ? 2 : 0;
    const edit = { rest: improve ? 0 : 2, jointFault: "bend" };
    const edits = { head: edit, body: { far: improve } };
    const { next, refused } = review(["head"], { parts: edits }, 1);
    assert.deepEqual(refused, []);
    assert.equal(next.parts[1]!.rest, edit.rest);
    assert.equal(next.parts[0]!.far, improve);
  }
});

test("each refused resize names its own held copy and leaves a valid bend correction intact", () => {
  const { rig, parts, review, head, legParts } = drawing(4);
  rig.images.other = "other.png";
  parts.other = parts.upper!;
  for (const leg of legParts.slice(2)) leg.pictures = ["other"];
  head.rest = 2;
  const edits = {
    leg0: { size: 1.2, jointFault: "gap" },
    leg2: { wide: 1.2, jointFault: "stump" },
    head: { rest: 0, jointFault: "bend" },
  };
  const { next, refused } = review(["leg1", "leg3", "head"], { parts: edits });
  assert.equal(refused.length, 2);
  for (const details of [
    ["leg0", "leg1", "gap"],
    ["leg2", "leg3", "stump"],
  ])
    assert.ok(refused.some((line) => details.every((value) => line.includes(value))));
  assert.equal(next.parts[1]!.rest, 0);
});

test("a rollback that misses alternate paint restores the previous assembly", () => {
  const { rig, parts, body, side } = drawing(0);
  body.pictures.push("turn");
  rig.images.turn = "turn.png";
  parts.turn = parts.body!;
  // Shrinking the trunk would lower the root below ground.
  rig.height = 10;
  const fitted = new Set(["head", "body"]);
  const edits = {
    body: { size: 0.5, jointFault: "too long", offsets: { turn: [80, 0] as [number, number] } },
    head: { attach: [0.8, 12 / 156] as [number, number], jointFault: "gap" },
  };
  const changes = jointChanges(rig, fitted, edits);
  const next = corrected(rig, { parts: edits }, [], false);
  const painted = Object.keys(parts);
  const prepared = prepareFit(next, parts, painted, silhouette(side));
  assert.deepEqual(attachmentWarnings(next, prepared.images), []);
  const refused: string[] = [];
  fitStanding(next, parts, painted, side, { fitted }, { ...changes, refused }, prepared);
  assert.ok(refused.some((line) => line.includes("gap")));
  assert.deepEqual(attachmentWarnings(next, prepared.images), []);
  assert.deepEqual(next.parts, rig.parts);
});

test("conflicting shared sizes leave both fitted legs alone", () => {
  const { review, legParts } = drawing(2);
  const { next, refused } = review(["leg0", "leg1"], {
    parts: {
      leg0: { jointFault: "long", size: 0.8 },
      leg1: { jointFault: "short", size: 1.2 },
    },
  });
  assert.equal(refused.length, 2);
  assert.deepEqual(
    next.parts.filter((p) => p.pictures[0] === "upper"),
    legParts,
  );
});

test("an unfitted inset keeps its correction with or without a fault description", () => {
  for (const jointFault of ["off seam", ""]) {
    const { side, rig, parts, block } = drawing(0);
    block("badge", "body", 128, 174, 24, 24, [255, 0, 0]);
    const painted = Object.keys(parts);
    const state = { fitted: new Set<string>() };
    fitStanding(rig, parts, painted, side, state);
    assert.equal(state.fitted.size, 0);
    const edits = { badge: { attach: [0.56, 0.5] as [number, number], jointFault } };
    const changes = jointChanges(rig, state.fitted, edits);
    const next = corrected(rig, { parts: edits }, [], false);
    const refused: string[] = [];
    fitStanding(next, parts, painted, side, state, { ...changes, refused });
    assert.deepEqual(refused, []);
    assert.deepEqual(next.parts.at(-1)!.attach, [0.56, 0.5]);
    fitStanding(next, parts, painted, side, state);
    assert.deepEqual(next.parts.at(-1)!.attach, [0.56, 0.5]);
  }
});

test("a placed inset stays put through two more fits of other joints", () => {
  const { side, rig, parts, block } = drawing(0);
  const badge = block("badge", "body", 128, 174, 24, 24, [255, 0, 0]);
  badge.attach[0] += 0.06;
  const painted = Object.keys(parts);
  const state = { fitted: new Set<string>() };
  fitStanding(rig, parts, painted, side, state);
  assert.ok(state.fitted.has("badge"));
  const edits = { badge: { attach: [0.56, 0.5] as [number, number], jointFault: "off seam" } };
  const changes = jointChanges(rig, state.fitted, edits);
  const next = corrected(rig, { parts: edits }, [], false);
  const placed = structuredClone(next.parts.at(-1));
  const refused: string[] = [];
  fitStanding(next, parts, painted, side, state, { ...changes, refused });
  assert.deepEqual(refused, []);
  assert.deepEqual(next.parts.at(-1), placed);
  for (const rest of [16, -16]) {
    next.parts[1]!.rest = rest;
    const match = fitStanding(next, parts, painted, side, state);
    assert.ok("after" in match && match.after > match.before);
    assert.notEqual(next.parts[1]!.rest, rest);
    assert.deepEqual(next.parts.at(-1), placed);
  }
});

test("a clean second fit retains a foot correction as the attachment improves", () => {
  const { rig, parts, side } = drawing(2);
  const shin = rig.parts.find((p) => p.name === "shin0")!;
  shin.attach[0] += 0.25;
  const angles = Object.fromEntries(rig.parts.map((p) => [p.name, 0]));
  rig.cycles.walk = {
    travels: false,
    moments: [0, 1].map(() => ({
      angles: { ...angles },
      contact: { part: "shin0", pin: [0.5, 1] },
    })),
  };
  // Correct the upper joint, leaving the foot attachment free to improve.
  const upper = rig.parts.find((p) => p.name === "leg0")!;
  const change = { leg0: { jointFault: "misaligned", attach: [...upper.attach] as Part["pin"] } };
  upper.attach[0] += 0.05;
  const state = { fitted: new Set(["leg0"]), ratio: 1 };
  const edits = jointChanges(rig, state.fitted, change, {
    moment: () => ({ angles: { shin0: 9 } }),
  });
  const next = structuredClone(rig);
  next.parts.find((p) => p.name === "leg0")!.attach = change.leg0.attach;
  for (const m of next.cycles.walk!.moments) m.angles.shin0 = 9;
  const refused: string[] = [];
  fitStanding(next, parts, Object.keys(parts), side, state, { ...edits, refused });
  assert.deepEqual(refused, []);
  const attachment = () => next.parts.find((p) => p.name === "shin0")!.attach[0];
  const before = attachment();
  const match = fitStanding(next, parts, Object.keys(parts), side, state);
  assert.ok("after" in match && match.after > match.before);
  assert.ok(Math.abs(attachment() - 0.5) < Math.abs(before - 0.5));
  assert.deepEqual(next.parts.find((p) => p.name === "leg0")!.attach, change.leg0.attach);
  assert.equal(next.cycles.walk!.moments[0]!.angles.shin0, 9);
});
