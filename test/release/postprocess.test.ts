import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createRaster,
  getPixel,
  opaqueBox,
  parseHex,
  setPixel,
  toHex,
} from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import {
  isCutOut,
  overContrast,
  postprocessFrames,
  sideBySide,
  styleFrames,
} from "../../src/postprocess.ts";
import { resolveStyle } from "../../src/style.ts";

const palette = ["#202020", "#d03030", "#30a040", "#f0f0f0"];
const frame = { width: 16, height: 16 };
const anchor = { x: 8, y: 14 };

function blobFrame(opaque: boolean, offset = 0): Raster {
  const r = createRaster(40, 40);
  for (let y = 0; y < 40; y++) {
    for (let x = 0; x < 40; x++) setPixel(r, x, y, opaque ? [255, 255, 255, 255] : [0, 0, 0, 0]);
  }
  for (let y = 8; y < 32; y++) {
    for (let x = 10 + offset; x < 28 + offset; x++) {
      const edge = x === 10 + offset ? 100 : 255;
      setPixel(
        r,
        x,
        y,
        y < 20 ? [200, 50, 50, opaque ? 255 : edge] : [40, 160, 70, opaque ? 255 : edge],
      );
    }
  }
  return r;
}

const options = { frame, frameCount: 2, anchor, palette };

test("opaque background is keyed to true alpha", () => {
  const out = postprocessFrames([blobFrame(true), blobFrame(true, 2)], options);
  assert.equal(getPixel(out.strip, 0, 0)[3], 0);
  assert.ok(opaqueBox(out.strip, { x: 0, y: 0, ...frame }));
});

test("soft alpha comes out strictly 0 or 255, sized frame*count", () => {
  const out = postprocessFrames([blobFrame(false), blobFrame(false, 2)], options);
  assert.equal(out.strip.width, 32);
  assert.equal(out.strip.height, 16);
  for (let i = 3; i < out.strip.data.length; i += 4) {
    assert.ok(out.strip.data[i] === 0 || out.strip.data[i] === 255);
  }
});

test("opaque colours are palette colours and used palette is exact", () => {
  const out = postprocessFrames([blobFrame(true), blobFrame(true)], options);
  const seen = new Set<string>();
  for (let y = 0; y < out.strip.height; y++) {
    for (let x = 0; x < out.strip.width; x++) {
      const p = getPixel(out.strip, x, y);
      if (p[3] === 255) seen.add(toHex([p[0], p[1], p[2]]));
    }
  }
  for (const c of seen) assert.ok(palette.includes(c));
  assert.deepEqual(
    out.palette,
    palette.filter((c) => seen.has(toHex(parseHex(c)))),
  );
  assert.deepEqual(out.palette, ["#d03030", "#30a040"]);
});

test("the bottom row is the anchor's row, the box centred on its column, and bounds equal the union box", () => {
  const out = postprocessFrames([blobFrame(true), blobFrame(true, 2)], options);
  let x0 = 99;
  let y0 = 99;
  let x1 = -1;
  let y1 = -1;
  for (let i = 0; i < 2; i++) {
    const box = opaqueBox(out.strip, { x: i * 16, y: 0, ...frame });
    assert.ok(box);
    assert.equal(box.y + box.height - 1, anchor.y);
    assert.ok(Math.abs(box.x + box.width / 2 - anchor.x) <= 0.5);
    x0 = Math.min(x0, box.x);
    y0 = Math.min(y0, box.y);
    x1 = Math.max(x1, box.x + box.width);
    y1 = Math.max(y1, box.y + box.height);
  }
  assert.deepEqual(out.bounds, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
});

test("a fractional anchor row is rounded, so each frame lands whole in its own cell", () => {
  const whole = postprocessFrames([blobFrame(true), blobFrame(true, 2)], options);
  const half = postprocessFrames([blobFrame(true), blobFrame(true, 2)], {
    ...options,
    anchor: { x: 8, y: 13.5 },
  });
  for (let i = 0; i < 2; i++) {
    const cell = { x: i * 16, y: 0, ...frame };
    assert.deepEqual(opaqueBox(half.strip, cell), opaqueBox(whole.strip, cell));
  }
});

test("wrong frame count throws", () => {
  assert.throws(() => postprocessFrames([blobFrame(true)], options), /frames/);
});

/** A dark body with a pale belly along its bottom edge, on a light background the belly is near. */
function paleBellyFrame(): Raster {
  const r = createRaster(40, 40);
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) setPixel(r, x, y, [230, 230, 230, 255]);
  for (let y = 10; y < 27; y++) {
    for (let x = 6; x < 35; x++) {
      const belly = y >= 22 && x >= 10 && x < 31;
      setPixel(r, x, y, belly ? [205, 205, 215, 255] : [90, 60, 40, 255]);
    }
  }
  return r;
}

test("a pale belly next to a light background stays the subject's", () => {
  const bellyPalette = ["#5a3c28", "#cdcdd7"];
  const out = postprocessFrames([paleBellyFrame()], {
    frame: { width: 48, height: 48 },
    frameCount: 1,
    anchor: { x: 24, y: 46 },
    palette: bellyPalette,
  });
  assert.deepEqual(out.palette, bellyPalette, "the belly's colour reaches the frame");
  const box = opaqueBox(out.strip);
  assert.ok(box);
  // The body is 29 x 17 with its belly; without it, 29 x 12.
  assert.ok(Math.abs(box.height / box.width - 17 / 29) < 0.05, `${box.width} x ${box.height}`);
});

test("one stray semi-transparent pixel does not make an opaque image count as cut out", () => {
  const stray = (offset: number) => {
    const r = blobFrame(true, offset);
    setPixel(r, 20, 36, [255, 255, 255, 200]);
    return r;
  };
  assert.equal(isCutOut(stray(0)), false);
  assert.equal(isCutOut(blobFrame(false)), true);
  const out = postprocessFrames([stray(0), stray(2)], options);
  assert.equal(getPixel(out.strip, 0, 0)[3], 0, "the background was removed");
  const box = opaqueBox(out.strip, { x: 0, y: 0, ...frame });
  assert.ok(box && box.width < frame.width - 2, "the figure is the blob, not the whole image");
});

/** A cut-out subject 24 px wide standing on the bottom edge (15% of the border) over clear `under`. */
function standingCutOut(body: [number, number, number], under: [number, number, number]): Raster {
  const r = createRaster(40, 40);
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) setPixel(r, x, y, [...under, 0]);
  for (let y = 10; y < 40; y++) {
    for (let x = 8; x < 32; x++) setPixel(r, x, y, y < 14 ? [200, 50, 50, 255] : [...body, 255]);
  }
  return r;
}

test("a cut-out whose subject covers part of the border keeps its own transparency", () => {
  for (const [body, under] of [
    [
      [12, 12, 12],
      [0, 0, 0],
    ],
    [
      [245, 245, 240],
      [255, 255, 255],
    ],
  ] as [number, number, number][][]) {
    const image = standingCutOut(
      body as [number, number, number],
      under as [number, number, number],
    );
    assert.equal(isCutOut(image), true);
    const out = postprocessFrames([image], {
      frame: { width: 48, height: 48 },
      frameCount: 1,
      anchor: { x: 24, y: 46 },
      palette: [toHex(body as [number, number, number]), "#c83232"],
    });
    const box = opaqueBox(out.strip);
    assert.ok(box);
    // The whole subject (24 x 30) survives, not only its marking.
    assert.ok(Math.abs(box.height / box.width - 30 / 24) < 0.1, `${box.width} x ${box.height}`);
  }
});

test("a cut-out is shown over the colour farthest from its own", () => {
  const cut = createRaster(2, 1);
  setPixel(cut, 0, 0, [250, 250, 250, 255]);
  setPixel(cut, 1, 0, [0, 0, 0, 0]);
  const shown = overContrast(cut);
  assert.notEqual(shown.colour, "#ffffff");
  assert.deepEqual(getPixel(shown.image, 0, 0), [250, 250, 250, 255]);
  assert.deepEqual(getPixel(shown.image, 1, 0), [...parseHex(shown.colour), 255]);
  const strip = sideBySide([cut, cut]);
  assert.equal(strip.width, 4);
  assert.deepEqual(getPixel(strip, 2, 0), [250, 250, 250, 255]);
});

test("a painted cut-out with hundreds of thousands of colours is shown", () => {
  const cut = createRaster(512, 512);
  for (let n = 0; n < 512 * 512; n++)
    setPixel(cut, n % 512, Math.floor(n / 512), [n >> 16, (n >> 8) & 255, n & 255, 255]);
  assert.equal(overContrast(cut).image.width, 512);
});

/**
 * Three cut-out 12x12 frames whose figures differ in size, so each lands elsewhere in its frame
 * (scale 1, feet on the anchor), and a faint pixel at alpha 50 touching frame 1's figure on its
 * right, one column past every figure.
 */
function movingFrames(): Raster[] {
  return [
    { width: 4, height: 4 },
    { width: 8, height: 6 },
    { width: 2, height: 10 },
  ].map(({ width, height }, i) => {
    const r = createRaster(12, 12);
    for (let y = 1; y < 1 + height; y++)
      for (let x = 1; x < 1 + width; x++) setPixel(r, x, y, [200, 50, 50, 255]);
    if (i === 1) setPixel(r, 9, 3, [200, 50, 50, 50]);
    return r;
  });
}
// Frame 0 at x 4..7, y 8..11; frame 1 at x 2..9, y 6..11, its faint pixel at x 10; frame 2 at
// x 5..6, y 2..11.
const movingBounds = { x: 2, y: 2, width: 8, height: 10 };
const movingFrame = { width: 12, height: 12 };

test("styleFrames: bounds are in frame coordinates at the style's alpha threshold", () => {
  const styled = (threshold: number) =>
    styleFrames(movingFrames(), {
      frame: movingFrame,
      anchor: { x: 6, y: 11 },
      style: resolveStyle({ alpha: { mode: "soft", threshold } }),
    });
  const above = styled(100);
  const any = styled(1);
  assert.ok(above && any);
  // The faint pixel stays in the strip under either threshold; only the bounds leave it out.
  assert.deepEqual(above.strip.data, any.strip.data);
  assert.deepEqual(above.bounds, movingBounds);
  assert.deepEqual(any.bounds, { ...movingBounds, width: 9 });
});

test("postprocessFrames: bounds are in frame coordinates over its binary strip", () => {
  // An unstyled profile's threshold is 1; a cut-out frame's alpha is cut at 128 before measuring,
  // so the faint pixel is not in the strip and every pixel left is 0 or 255.
  const out = postprocessFrames(movingFrames(), {
    frame: movingFrame,
    frameCount: 3,
    anchor: { x: 6, y: 11 },
    palette,
  });
  assert.deepEqual(out.bounds, movingBounds);
});
