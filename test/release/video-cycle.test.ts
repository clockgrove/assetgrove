import assert from "node:assert/strict";
import { test } from "node:test";
import { InputError } from "../../src/errors.ts";
import { createRaster, getPixel, setPixel } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { chooseCycleFrames, joinSheet } from "../../src/animation/video-cycle.ts";

/** A square on a flat background, at one of `period` positions across the frame. */
function clip(length: number, period: number): Raster[] {
  return Array.from({ length }, (_, t) => {
    const frame = createRaster(80, 16);
    for (let i = 0; i < frame.data.length; i += 4) frame.data.set([200, 200, 200, 255], i);
    const left = (t % period) * 8;
    for (let y = 4; y < 12; y++)
      for (let x = left; x < left + 8; x++) setPixel(frame, x, y, [0, 0, 0, 255]);
    return frame;
  });
}

test("an unbounded clip takes one period of the motion and never takes the repeated first pose", () => {
  // 25 frames: 2.5 periods; frames 10 and 20 both equal frame 0, and the shorter repeat wins.
  const choice = chooseCycleFrames(clip(25, 10), 5, { bounded: false });
  assert.equal(choice.period, 10);
  assert.equal(choice.seamDistance, 0);
  assert.deepEqual(choice.frames, [0, 2, 4, 6, 8]);
});

test("an unbounded clip that opens holding still loops the motion after it, not the stillness", () => {
  // As live image-to-video clips do: 6 frames of a settling pose off the motion's path, then a
  // period-8 motion. The stillness repeats itself at frame 5 but never leaves its pose.
  const still = clip(1, 8)[0] as Raster;
  for (let x = 72; x < 80; x++) setPixel(still, x, 0, [0, 0, 0, 255]);
  const choice = chooseCycleFrames(Array(6).fill(still).concat(clip(24, 8)), 4, { bounded: false });
  assert.equal(choice.period, 8);
  assert.equal(choice.seamDistance, 0);
  assert.deepEqual(choice.frames, [6, 8, 10, 12]);
});

test("a pose the motion passes going the other way is no loop's seam", () => {
  // A swing out and back over 8 frames (positions 0 1 2 3 4 3 2 1): frames 3 and 5 hold the same
  // pose with the motion reversed, so only the full swing, 8 frames, loops.
  const swing = clip(5, 8);
  const back = [0, 1, 2, 3, 4, 3, 2, 1];
  const choice = chooseCycleFrames(
    Array.from({ length: 20 }, (_, t) => swing[back[t % 8] as number] as Raster),
    2,
    { bounded: false },
  );
  assert.equal(choice.period, 8);
  assert.deepEqual(choice.frames, [0, 4]);
});

test("a low-motion cycle that never moves far from its start pose still loops one period", () => {
  // A small figure bobbing 4 px over a 10-frame period on a large frame: no frame moves 0.01 from
  // the start pose, yet the clip repeats every 10 frames and must loop there, not be taken whole.
  const bob = [0, 1, 2, 3, 4, 4, 3, 2, 1, 0];
  const frames = Array.from({ length: 45 }, (_, t) => {
    const frame = createRaster(128, 128);
    for (let i = 0; i < frame.data.length; i += 4) frame.data.set([200, 200, 200, 255], i);
    const top = 40 + (bob[t % 10] as number);
    for (let y = top; y < top + 24; y++)
      for (let x = 60; x < 68; x++) setPixel(frame, x, y, [0, 0, 0, 255]);
    return frame;
  });
  const choice = chooseCycleFrames(frames, 6, { bounded: false });
  assert.equal(choice.period, 10);
  assert.equal(choice.seamDistance, 0);
  assert.deepEqual(choice.frames, [0, 2, 3, 5, 7, 8]);
});

test("a bounded clip drops its last frame, which is the first pose again", () => {
  const choice = chooseCycleFrames(clip(9, 8).slice(0, 8).concat(clip(1, 8)), 4, { bounded: true });
  assert.equal(choice.period, 8);
  assert.deepEqual(choice.frames, [0, 2, 4, 6]);
  assert.equal(choice.seamDistance, 0);
});

test("a one-shot action takes its frames across the whole clip, its last frame included", () => {
  // 20 frames of a periodic motion: a loop would stop at the repeat at 8 and drop the end.
  const choice = chooseCycleFrames(clip(20, 8), 5, { bounded: false, loop: false });
  assert.equal(choice.loop, false);
  assert.equal(choice.period, 19);
  assert.deepEqual(choice.frames, [0, 5, 10, 14, 19]);
});

test("a one-shot action bounded by a last frame ends on that frame", () => {
  // The last frame is not the first pose: it is the action's end, not a loop's seam.
  const ending = chooseCycleFrames(clip(12, 30), 4, { bounded: true, loop: false });
  assert.deepEqual(ending.frames, [0, 4, 7, 11]);
});

test("a count the clip cannot supply is refused", () => {
  assert.throws(() => chooseCycleFrames(clip(5, 4), 5, { bounded: false }), InputError);
});

test("joinSheet puts frames in a grid with background gutters and a background trailing cell", () => {
  const cell = createRaster(4, 4);
  for (let i = 0; i < cell.data.length; i += 4) cell.data.set([9, 8, 7, 255], i);
  const sheet = joinSheet([cell, cell, cell], 2, 1, [1, 2, 3]);
  assert.equal(sheet.width, 11);
  assert.equal(sheet.height, 11);
  assert.deepEqual(getPixel(sheet, 0, 0), [1, 2, 3, 255]);
  assert.deepEqual(getPixel(sheet, 5, 2), [1, 2, 3, 255]);
  assert.deepEqual(getPixel(sheet, 1, 1), [9, 8, 7, 255]);
  assert.deepEqual(getPixel(sheet, 7, 7), [1, 2, 3, 255]);
});
