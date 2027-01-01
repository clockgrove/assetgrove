import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildLayers as assemble,
  lift,
  liftGroups,
  type Thing,
  type Cutout,
} from "../../src/image/layers.ts";
import { createRaster, getPixel, type Raster, setPixel } from "../../src/image/raster.ts";

function paint(
  image: Raster,
  x: number,
  y: number,
  width: number,
  height: number,
  colour: number[],
) {
  for (let v = y; v < y + height; v++)
    for (let u = x; u < x + width; u++) setPixel(image, u, v, [...colour, 255]);
}

function buildLayers(
  approved: Raster,
  background: Raster,
  keyed: Raster | Raster[],
  key: string,
  things: Thing[],
) {
  const cuts = new Map<Thing, Cutout>();
  for (const [i, group] of liftGroups(things).entries())
    lift(Array.isArray(keyed) ? keyed[i]! : keyed, group, key, cuts);
  return assemble(approved, background, cuts, things);
}

// Script separate replies for overlapping boxes by foreground colour.
function isolate(sheet: Raster, red: number) {
  const image = structuredClone(sheet);
  for (let i = 0; i < image.data.length; i += 4)
    if (image.data[i] !== red) image.data.set([0, 255, 0, 255], i);
  return image;
}

function scene(offset = 0) {
  const background = createRaster(200, 160);
  paint(background, 0, 0, 200, 160, [200, 200, 200]);
  const approved = structuredClone(background);
  const keyed = createRaster(200, 160);
  paint(keyed, 0, 0, 200, 160, [0, 255, 0]);
  for (const image of [approved, keyed]) {
    const x = image === approved ? 40 : 40 + offset;
    paint(image, x, 25, 100, 100, [160, 160, 160]);
    paint(image, x + 10, 35, 20, 20, [200, 200, 200]);
    paint(image, 0, 0, 16, 24, [70, 30, 50]);
  }
  paint(approved, 130, 125, 36, 9, [100, 100, 100]);
  const run = () =>
    buildLayers(approved, background, keyed, "#00ff00", [
      { name: "flag", x: 0, y: 0, width: 20, height: 30, grounded: false },
      { name: "well", x: 30, y: 15, width: 120, height: 115, grounded: true },
    ]);
  return { run, approved, background, keyed };
}

test("layers preserve placement, clipped edges, interior colours and optional soft shadows", () => {
  const { pieces, rebuilt, faults } = scene().run();
  assert.deepEqual(faults, []);
  assert.deepEqual([rebuilt.width, rebuilt.height], [200, 160]);
  assert.equal(pieces.length, 2);
  const [flag, well] = pieces;
  assert.equal(flag!.shadow, undefined);
  assert.deepEqual(getPixel(rebuilt, 0, 0), [70, 30, 50, 255]);
  const { image, shadow, ...placement } = well!;
  assert.deepEqual(placement, {
    x: 40,
    y: 25,
    width: 100,
    height: 100,
    groundY: 125,
    depth: 1,
    shadowColour: [0.5, 0.5, 0.5],
    name: "well",
  });
  assert.deepEqual(getPixel(image, 15, 15), [200, 200, 200, 255]);
  assert.ok(shadow);
  assert.deepEqual(getPixel(shadow.image, 140 - shadow.x, 130 - shadow.y), [0, 0, 0, 128]);
  assert.equal(getPixel(rebuilt, 140, 130)[0], 100);
});

test("alignment recovers a single shift beyond the proposal margin", () => {
  for (const offset of [0, 1, 2, 3, 18]) {
    const { metrics, faults } = scene(offset).run();
    assert.equal(metrics.pieces[1]!.shift, offset);
    assert.ok(metrics.pieces[1]!.difference < 0.03);
    assert.deepEqual(faults, []);
  }
});

test("an edit stretched beyond the reviewed box cannot be aligned", () => {
  const { keyed, run } = scene();
  paint(keyed, 140, 25, 25, 100, [160, 160, 160]);
  assert.ok(run().faults.some((f) => f.name === "piece" && f.detail.startsWith("well:")));
});

test("a repainted piece fails independently of the full scene", () => {
  const { keyed, run } = scene();
  paint(keyed, 60, 70, 21, 20, [10, 10, 10]);
  const accepted = run();
  assert.deepEqual(accepted.faults, []);
  assert.ok(accepted.metrics.pieces[1]!.difference >= 0.042);
  paint(keyed, 60, 70, 21, 20, [160, 160, 160]);
  paint(keyed, 0, 0, 16, 24, [10, 10, 10]);
  const { metrics, faults } = run();
  assert.ok(metrics.pieces[0]!.difference > 0.03);
  assert.ok(metrics.rebuilt < 0.015);
  assert.equal(faults.length, 1);
});

test("background changes are scored before copying approved pixels", () => {
  const { background, run } = scene();
  paint(background, 160, 10, 16, 16, [40, 40, 40]);
  const accepted = run();
  assert.ok(accepted.metrics.background > 0.01);
  assert.deepEqual(accepted.faults, []);
  assert.equal(getPixel(accepted.background, 165, 15)[0], 200);
  paint(background, 160, 10, 18, 18, [40, 40, 40]);
  const { metrics, faults } = run();
  assert.ok(metrics.background > 0.015);
  assert.ok(metrics.rebuilt < 0.015);
  assert.equal(faults.length, 1);
});

test("the shadow-on reconstruction has its own full-frame limit", () => {
  const { keyed, run } = scene();
  paint(keyed, 90, 70, 25, 25, [0, 0, 0]);
  const { metrics, faults } = run();
  assert.ok(metrics.rebuilt > 0.015);
  assert.equal(metrics.background, 0);
  assert.equal(faults.length, 2);
});

test("an unchanged plate cannot pass by hiding the original under the cutout", () => {
  const { run, background, approved } = scene();
  background.data.set(approved.data);
  assert.equal(run().faults.length, 2);
  for (let i = 0; i < background.data.length; i += 4) background.data[i]!++;
  setPixel(background, 1, 1, [255, 255, 255, 255]);
  assert.equal(run().faults.length, 2);
});

test("a returned flat ground can differ from the requested key", () => {
  const { approved, background, keyed } = scene();
  for (let i = 0; i < keyed.data.length; i += 4)
    if (keyed.data[i + 1] === 255) keyed.data.set([250, 5, 250], i);
  const copy = structuredClone(keyed);
  paint(copy, 0, 0, 16, 24, [250, 5, 250]);
  for (const box of [
    { x: 30, y: 15, width: 120, height: 115 },
    { x: 0, y: 0, width: 200, height: 160 },
  ]) {
    const { pieces, faults } = buildLayers(
      approved,
      background,
      box.x === 0 ? [isolate(keyed, 70), copy] : keyed,
      "#ff00ff",
      [
        { name: "flag", x: 0, y: 0, width: 20, height: 30, grounded: false },
        { name: "well", ...box, grounded: true },
      ],
    );
    assert.deepEqual(faults, []);
    assert.deepEqual(
      pieces.map((p) => p.width),
      [16, 100],
    );
  }
});

test("a sign leaves a separate barrel under its arm intact across overlapping boxes", () => {
  const background = createRaster(200, 160);
  background.data.fill(255);
  const approved = structuredClone(background),
    keyed = createRaster(200, 160);
  paint(keyed, 0, 0, 200, 160, [0, 255, 0]);
  for (const image of [approved, keyed]) {
    paint(image, 10, 10, 80, 20, [100, 60, 30]);
    paint(image, 10, 30, 10, 100, [100, 60, 30]);
    paint(image, 70, 80, 40, 40, [20, 40, 60]);
  }
  for (const width of [80, 120]) {
    const { pieces, faults } = buildLayers(
      approved,
      background,
      [isolate(keyed, 20), isolate(keyed, 100)],
      "#00ff00",
      [
        { name: "barrel", x: 70, y: 80, width: 40, height: 40, grounded: true },
        { name: "sign", x: 10, y: 10, width, height: 120, grounded: true },
      ],
    );
    assert.equal(pieces[0]!.width, 40);
    assert.equal(getPixel(pieces[1]!.image, 65, 80)[3], 0);
    assert.deepEqual(faults, []);
  }
});

test("a hanging flag takes its wall shadow with it", () => {
  const { approved, run } = scene();
  paint(approved, 16, 2, 18, 20, [100, 100, 100]);
  const { pieces, faults, rebuilt } = run();
  assert.deepEqual(faults, []);
  assert.ok(pieces[0]!.shadow);
  assert.equal(getPixel(rebuilt, 24, 10)[0], 100);
});

test("a joined front barrel keeps its pixels inside the sign box", () => {
  const background = createRaster(200, 160);
  background.data.fill(255);
  const approved = structuredClone(background),
    keyed = createRaster(200, 160);
  paint(keyed, 0, 0, 200, 160, [0, 255, 0]);
  for (const image of [approved, keyed]) {
    paint(image, 10, 10, 100, 20, [100, 60, 30]);
    paint(image, 50, 30, 10, 100, [100, 60, 30]);
    paint(image, 40, 80, 40, 40, [20, 40, 60]);
  }
  const sign = isolate(keyed, 100);
  paint(sign, 50, 30, 10, 100, [100, 60, 30]);
  const { pieces, faults } = buildLayers(
    approved,
    background,
    [sign, isolate(keyed, 20)],
    "#00ff00",
    [
      { name: "sign", x: 10, y: 10, width: 100, height: 120, grounded: true },
      { name: "barrel", x: 40, y: 80, width: 40, height: 40, grounded: true },
    ],
  );
  assert.deepEqual(faults, []);
  assert.equal(pieces[1]!.width, 40);
  assert.equal(getPixel(pieces[0]!.image, 45, 80)[3], 255);
});

test("a removed post beside a flag counts against the background", () => {
  for (const colour of [
    [90, 60, 30],
    [60, 60, 60],
  ]) {
    const { approved, run } = scene();
    paint(approved, 16, 0, 10, 120, colour);
    const { metrics, pieces } = run();
    assert.ok(metrics.background > 0.005);
    assert.equal(pieces[0]!.shadow, undefined);
  }
});

test("the well keeps its shadow under a hanging flag in either depth order", () => {
  const { approved, keyed, background } = scene();
  for (const image of [approved, keyed]) paint(image, 145, 100, 28, 24, [70, 30, 50]);
  const things = [
    { name: "flag", x: 145, y: 100, width: 28, height: 24, grounded: false },
    { name: "well", x: 40, y: 25, width: 100, height: 100, grounded: true },
    { name: "corner", x: 0, y: 0, width: 16, height: 24, grounded: false },
  ];
  for (const order of [things, things.toReversed()]) {
    const { pieces, faults } = buildLayers(approved, background, keyed, "#00ff00", order);
    assert.deepEqual(faults, []);
    assert.equal(pieces.find((p) => p.name === "flag")!.shadow, undefined);
    assert.equal(pieces.find((p) => p.name === "well")!.shadow!.image.width, 38);
  }
});

test("dominant front pixels distinguish a joined body from an overlapping arm", () => {
  for (const joinedPost of [true, false]) {
    const background = createRaster(200, 160);
    background.data.fill(255);
    const approved = structuredClone(background),
      keyed = createRaster(200, 160);
    paint(keyed, 0, 0, 200, 160, [0, 255, 0]);
    for (const image of [approved, keyed]) {
      paint(image, 10, 10, 100, 20, [100, 60, 30]);
      paint(image, joinedPost ? 50 : 10, 30, 10, 100, [100, 60, 30]);
      paint(image, 40, 80, 60, 40, [20, 40, 60]);
      if (joinedPost) paint(image, 80, 60, 4, 4, [20, 40, 60]);
      else paint(image, 100, 80, 40, 40, [90, 80, 70]);
    }
    const lamp = isolate(keyed, 100);
    if (joinedPost) paint(lamp, 50, 30, 10, 100, [100, 60, 30]);
    const well = isolate(keyed, 20);
    if (!joinedPost) paint(well, 100, 80, 40, 40, [90, 80, 70]);
    const { pieces, faults } = buildLayers(approved, background, [lamp, well], "#00ff00", [
      { name: "lamp", x: 10, y: 10, width: 100, height: 120, grounded: true },
      {
        name: "well",
        x: 40,
        y: joinedPost ? 60 : 24,
        width: 60,
        height: joinedPost ? 60 : 96,
        grounded: true,
      },
      ...(joinedPost
        ? []
        : [{ name: "barrel", x: 100, y: 80, width: 40, height: 40, grounded: true }]),
    ]);
    assert.deepEqual(faults, []);
    assert.equal(getPixel(pieces[0]!.image, 45, 16)[3], 255);
    assert.equal(pieces[1]!.y, joinedPost ? 60 : 80);
    assert.equal(pieces[1]!.width, 60);
    assert.equal(getPixel(pieces[1]!.image, 15, 90 - pieces[1]!.y)[3], 255);
  }
});

test("a wide projected wall shadow stays with its hanging sign", () => {
  const { approved, run } = scene();
  paint(approved, 16, 2, 22, 20, [100, 100, 100]);
  const { pieces, faults, metrics, rebuilt } = run();
  assert.deepEqual(faults, []);
  assert.equal(metrics.background, 0);
  assert.ok(pieces[0]!.shadow);
  assert.equal(getPixel(rebuilt, 36, 10)[0], 100);
});

test("post behind a well keeps its hidden foot and approved visible pixels", () => {
  const background = createRaster(200, 160);
  background.data.fill(255);
  const approved = structuredClone(background);
  const post = createRaster(200, 160);
  paint(post, 0, 0, 200, 160, [0, 255, 0]);
  const well = structuredClone(post);

  paint(approved, 50, 10, 10, 90, [97, 57, 37]);
  for (const image of [well, approved]) paint(image, 35, 80, 65, 45, [80, 80, 80]);
  for (const [dx, dy] of [
    [18, 0],
    [0, 18],
    [0, 0],
  ] as const) {
    paint(post, 0, 0, 200, 160, [0, 255, 0]);
    paint(post, 50 + dx, 10 + dy, 10, 90, [90, 50, 30]);
    for (let row = 0; row < 70; row++)
      paint(post, 50 + dx, 10 + dy + row, 10, 1, [90 + ((row * 7) % 17) - 8, 50, 30]);
    paint(post, 180, 145, 4, 4, [90, 50, 30]);
    const result = buildLayers(approved, background, [post, well], "#00ff00", [
      { name: "post", x: 48, y: 8, width: 14, height: 88, grounded: true },
      { name: "well", x: 30, y: 75, width: 75, height: 55, grounded: true },
    ]);
    assert.deepEqual(result.faults, []);
    assert.equal(result.metrics.pieces[0]!.shift, dx + dy);
    const [back, front] = result.pieces;
    assert.deepEqual([back!.x, back!.y, back!.width, back!.height], [50, 10, 10, 90]);
    assert.equal(getPixel(back!.image, 4, 10)[0], 97);
    assert.equal(getPixel(back!.image, 4, 85)[0], 90);
    assert.equal(getPixel(back!.image, 4, 89)[3], 255);
    assert.equal(front!.y, 80);
    assert.equal(getPixel(front!.image, 19, 15)[0], 80);
    assert.deepEqual(result.rebuilt.data, approved.data);
  }
});

test("blue shade has one colour across stones and its blurred edge", () => {
  const { approved, background, run } = scene();
  for (const [i, stone] of [
    [150, 170, 150],
    [200, 200, 175],
    [225, 230, 200],
  ].entries()) {
    paint(background, 130 + i * 12, 125, 12, 9, stone);
    const dark = stone.map((v, c) => Math.round(v * [0.44, 0.57, 0.76][c]!));
    paint(approved, 130 + i * 12, 125, 12, 9, dark);
  }
  const result = run();
  assert.deepEqual(result.faults, []);
  const shade = result.pieces[1]!.shadow!;
  for (const x of [135, 147, 159]) {
    for (const y of [124, 130])
      assert.deepEqual(getPixel(shade.image, x - shade.x, y - shade.y).slice(0, 3), [0, 46, 100]);
    assert.deepEqual(getPixel(result.background, x, 130), getPixel(background, x, 130));
    const pixel = getPixel(result.rebuilt, x, 130);
    assert.ok(getPixel(approved, x, 130).every((v, c) => Math.abs(v - pixel[c]!) <= 10));
  }
});

test("repainted wall beside a foot counts against the plate", () => {
  const { approved, background, run } = scene();
  paint(approved, 140, 40, 50, 85, [110, 55, 25]);
  paint(background, 140, 40, 50, 85, [220, 190, 155]);
  const { metrics, faults } = run();
  assert.ok(metrics.background > 0.1);
  assert.ok(faults.some((f) => f.name === "background"));
});

test("ordinary plate drift beside a foot preserves approved ground", () => {
  const { background, run } = scene();
  paint(background, 0, 0, 200, 160, [207, 207, 207]);
  const result = run();
  assert.deepEqual(result.faults, []);
  assert.deepEqual(getPixel(result.background, 160, 140), [200, 200, 200, 255]);
});

test("shade between wheels inside the box is not a missing part", () => {
  const { approved, keyed, run } = scene();
  paint(keyed, 60, 110, 60, 15, [0, 255, 0]);
  paint(approved, 60, 110, 60, 15, [100, 100, 100]);
  const result = run();
  assert.deepEqual(result.faults, []);
  assert.equal(result.metrics.pieces[1]!.difference, 0);
  assert.equal(getPixel(result.background, 90, 120)[0], 200);
});

test("long tinted shadows travel with the post", () => {
  const background = createRaster(200, 280);
  paint(background, 0, 0, 200, 280, [200, 180, 140]);
  const approved = structuredClone(background);
  const post = createRaster(200, 280);
  paint(post, 0, 0, 200, 280, [0, 255, 0]);
  for (const image of [approved, post]) paint(image, 80, 10, 40, 120, [80, 40, 20]);
  paint(approved, 80, 130, 40, 120, [60, 80, 150]);
  const result = buildLayers(approved, background, post, "#00ff00", [
    { name: "post", x: 80, y: 10, width: 40, height: 120, grounded: true },
  ]);
  assert.deepEqual(result.faults, []);
  assert.deepEqual(getPixel(result.background, 90, 245), [200, 180, 140, 255]);
  assert.deepEqual(getPixel(result.rebuilt, 90, 245), [60, 80, 150, 255]);
});

test("missing foot counts against its owner before shadow recovery", () => {
  const { keyed, run } = scene();
  paint(keyed, 40, 105, 100, 20, [0, 255, 0]);
  assert.ok(run().faults.some((f) => f.name === "piece" && f.detail.startsWith("well:")));
});

test("soft edges retain their alpha and foreground colour", () => {
  const { approved, background } = scene();
  const image = createRaster(100, 100);
  paint(image, 0, 0, 100, 100, [160, 160, 160]);
  setPixel(image, 0, 0, [0, 0, 0, 128]);
  setPixel(background, 40, 25, [255, 255, 255, 255]);
  setPixel(approved, 40, 25, [127, 127, 127, 255]);
  const thing = { name: "well", x: 40, y: 25, width: 100, height: 100, grounded: true };
  const result = assemble(approved, background, new Map([[thing, { x: 40, y: 25, image }]]), [
    thing,
  ]);
  assert.deepEqual(getPixel(image, 0, 0), [0, 0, 0, 128]);
  assert.equal(getPixel(result.rebuilt, 40, 25)[0], 127);
});

test("a dark foot cannot supply its own shade", () => {
  for (const level of [200, 100, 0]) {
    const { approved, keyed, run } = scene();
    paint(approved, 40, 105, 100, 20, [45, 45, 48]);
    paint(keyed, 40, 105, 100, 20, [0, 255, 0]);
    paint(approved, 130, 125, 36, 9, [level, level, level]);
    if (!level) paint(approved, 140, 115, 30, 10, [88, 114, 152]);
    assert.ok(run().metrics.pieces[1]!.difference > 0.15);
    for (const x of [40, 100]) {
      paint(approved, x, 25, 40, 80, [200, 200, 200]);
      paint(keyed, x, 25, 40, 80, [0, 255, 0]);
    }
    assert.ok(run().metrics.pieces[1]!.difference > 0.4);
  }
});

test("a removed low bench cannot define the shade", () => {
  for (const colour of [
    [160, 80, 20],
    [60, 110, 40],
  ]) {
    const { approved, run } = scene();
    paint(approved, 130, 125, 36, 9, [200, 200, 200]);
    paint(approved, 140, 109, 50, 16, colour);
    assert.ok(run().metrics.background > 0.015);
    paint(approved, 140, 125, 50, 7, colour);
    assert.ok(run().metrics.background > 0.015);
  }
});

test("light and fading shadows leave clean ground", () => {
  for (const colour of [
    [194, 194, 194],
    [164, 164, 164],
    [144, 160, 184],
    [100, 100, 100],
  ]) {
    const { approved, background, run } = scene();
    paint(approved, 130, 125, 36, 9, colour);
    paint(approved, 165, 125, 1, 9, [196, 196, 196]);
    const result = run();
    assert.deepEqual(result.faults, []);
    assert.deepEqual(result.background.data, background.data);
    assert.deepEqual(getPixel(result.rebuilt, 145, 130), [...colour, 255]);
  }
});

test("dark contact under a foot stays joined to blue shade", () => {
  const { approved, background, run } = scene();
  paint(background, 40, 125, 126, 20, [170, 160, 150]);
  paint(approved, 40, 125, 126, 20, [34, 60, 94]);
  paint(approved, 40, 125, 100, 3, [10, 10, 12]);
  const result = run();
  assert.deepEqual(result.faults, []);
  const shadow = result.pieces[1]!.shadow!;
  assert.ok(getPixel(shadow.image, 90 - shadow.x, 122 - shadow.y)[3]! > 0);
  for (let x = 40; x < 140; x++)
    for (let y = 125; y <= 128; y++) {
      assert.deepEqual(getPixel(result.background, x, y), getPixel(background, x, y));
      const pixel = getPixel(result.rebuilt, x, y);
      assert.ok(getPixel(approved, x, y).every((v, c) => pixel[c]! <= v + 24));
    }
});

test("warm shade travels with the well", () => {
  const { approved, background, run } = scene();
  paint(background, 130, 125, 36, 9, [170, 130, 90]);
  paint(approved, 130, 125, 36, 9, [90, 60, 30]);
  const result = run();
  assert.deepEqual(result.faults, []);
  assert.deepEqual(result.background.data, background.data);
  assert.deepEqual(getPixel(result.rebuilt, 145, 130), [90, 60, 30, 255]);
});

test("varying plate drift stops at the shadow edge", () => {
  const { background, run } = scene();
  paint(background, 0, 0, 200, 160, [204, 204, 204]);
  paint(background, 120, 120, 80, 40, [211, 211, 211]);
  const result = run();
  assert.deepEqual(result.faults, []);
  assert.deepEqual(getPixel(result.background, 160, 140), [200, 200, 200, 255]);
});

test("a bottom margin can contain real shade", () => {
  const { approved, background, keyed } = scene();
  for (const width of [126, 100]) {
    paint(approved, 40, 125, 126, 20, [200, 200, 200]);
    paint(approved, 40, 125, width, 20, [100, 100, 100]);
    const result = buildLayers(approved, background, keyed, "#00ff00", [
      { name: "flag", x: 0, y: 0, width: 20, height: 30, grounded: false },
      { name: "well", x: 35, y: 20, width: 110, height: 117, grounded: true },
    ]);
    assert.deepEqual(result.faults, []);
    assert.equal(result.metrics.pieces[1]!.difference, 0);
  }
});

test("sideways shade clears ground above the foot line", () => {
  const { approved, background, run } = scene();
  paint(approved, 130, 125, 36, 9, [200, 200, 200]);
  const blue = [88, 114, 152];
  for (const colour of [blue, blue.toReversed()]) {
    paint(approved, 140, 116, 45, 8, colour);
    assert.deepEqual(run().background.data, background.data);
    paint(approved, 140, 95, 55, 30, colour);
    assert.deepEqual(run().background.data, background.data);
    paint(approved, 140, 95, 55, 30, [200, 200, 200]);
  }
});

test("plate drift leaves faint shadows and their tails on the layer", () => {
  const { approved, background, run } = scene();
  for (const drift of [1, 4]) {
    paint(background, 0, 0, 200, 160, Array(3).fill(200 + drift));
    for (let x = 0; x < 36; x++)
      paint(approved, 130 + x, 125, 1, 9, Array(3).fill(200 - Math.min(14, 36 - x)));
    const result = run();
    for (let x = 130; x < 166; x++)
      assert.equal(getPixel(result.background, x, 130)[0], 200 + drift);
  }
});

test("smooth drift on textured ground stops at shade", () => {
  const { approved, background, run } = scene();
  for (let y = 0; y < 160; y++)
    for (let x = 0; x < 200; x++) {
      const v = 160 + ((x + y) % 40);
      const d = Math.round(3 + 5 * Math.exp(-(((x - 155) / 16) ** 2)));
      if (getPixel(approved, x, y)[0] !== 200) continue;
      setPixel(approved, x, y, [v, v, v, 255]);
      setPixel(background, x, y, [v + d, v + d, v + d, 255]);
    }
  const result = run();
  assert.deepEqual(result.faults, []);
  for (let y = 134; y < 160; y++)
    for (let x = 0; x < 200; x++)
      assert.deepEqual(getPixel(result.background, x, y), getPixel(approved, x, y));
});

function lamps(scale: number, firstWidth = 28, second = [160, 120, 80]) {
  const plate = createRaster(250 * scale, 160 * scale);
  paint(plate, 0, 0, plate.width, plate.height, [200, 200, 200]);
  const frame = structuredClone(plate),
    sheet = structuredClone(plate);
  paint(sheet, 0, 0, sheet.width, sheet.height, [0, 255, 0]);
  const things = [30, 140].map((x, i) => {
    for (const image of [frame, sheet])
      paint(image, x * scale, 50 * scale, 12 * scale, 40 * scale, [50, 40, 30]);
    paint(
      frame,
      (x + (i ? -20 : 4)) * scale,
      90 * scale,
      (i ? 28 : firstWidth) * scale,
      (i || firstWidth >= 28 ? 10 : 1) * scale,
      i ? second : [80, 120, 160],
    );
    return {
      name: String(i),
      x: (x - 2) * scale,
      y: 48 * scale,
      width: 16 * scale,
      height: 44 * scale,
      grounded: true,
    };
  });
  return buildLayers(frame, plate, sheet, "#00ff00", things);
}

test("two coloured casts rebuild with their own factors", () => {
  const { pieces, rebuilt, faults } = lamps(1);
  assert.deepEqual(faults, []);
  assert.deepEqual(
    pieces.map((p) => p.shadowColour),
    [
      [0.4, 0.6, 0.8],
      [0.8, 0.6, 0.4],
    ],
  );
  assert.deepEqual(getPixel(rebuilt, 50, 95), [80, 120, 160, 255]);
  assert.deepEqual(getPixel(rebuilt, 125, 95), [160, 120, 80, 255]);
});

test("a long dark cast past the midpoint leaves the lighter neighbour its own tint", () => {
  const { pieces, faults, rebuilt } = lamps(1, 70, [190, 160, 120]);
  assert.deepEqual(faults, []);
  assert.deepEqual(pieces[1]!.shadowColour, [0.95, 0.8, 0.6]);
  assert.deepEqual(getPixel(rebuilt, 125, 95), [190, 160, 120, 255]);
});

test("doubling a scene preserves layer order, faults and scaled bounds", () => {
  const small = lamps(1),
    large = lamps(2);
  assert.deepEqual(large.faults, small.faults);
  assert.deepEqual(
    large.pieces.map((p) => p.name),
    small.pieces.map((p) => p.name),
  );
  for (const [i, p] of small.pieces.entries()) {
    const q = large.pieces[i]!;
    for (const k of ["x", "y", "width", "height"] as const)
      assert.ok(Math.abs(q[k] - 2 * p[k]) <= 2);
    const a = p.shadow!,
      b = q.shadow!;
    for (const k of ["x", "y"] as const) assert.ok(Math.abs(b[k] - 2 * a[k]) <= 2);
    for (const k of ["width", "height"] as const)
      assert.ok(Math.abs(b.image[k] - 2 * a.image[k]) <= 2);
  }
});

test("four exposed pixels qualify for local colour in a 40000 pixel scene", () => {
  for (const width of [3, 4, 5]) {
    const piece = lamps(1, width).pieces[0]!;
    if (width < 4) {
      assert.ok(!("shadowColour" in piece));
      const shadow = piece.shadow!;
      assert.deepEqual(
        getPixel(shadow.image, 35 - shadow.x, 90 - shadow.y).slice(0, 3),
        [133, 67, 0],
      );
    } else assert.deepEqual(piece.shadowColour, [0.4, 0.6, 0.8]);
  }
});
