import { InputError } from "../errors.ts";
import { createRaster } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";

export interface CycleChoice {
  sourceFrames: number;
  period: number;
  bounded: boolean;
  /** False for a one-shot action: the frames span the whole clip, its last frame included. */
  loop: boolean;
  seamDistance: number;
  /** 0-based source indices, ascending; an unbounded loop may start after the clip's first frame. */
  frames: number[];
}

const THUMB = 32;
/** How much worse a seam than the closest repeat's a shorter loop may have. */
const SEAM_SLACK = 0.002;
/** A low-motion clip's slack is this share of its largest move, so a near-repeat stays no seam. */
const SEAM_SLACK_SHARE = 0.05;
/**
 * How far a loop must move from its start pose before it returns: image-to-video clips hold the
 * key pose still for a few frames, and that stillness is no loop (live Kling clips, 2026-12-04).
 */
const DEPARTURE = 0.01;

function thumbnail(frame: Raster): Float64Array {
  const out = new Float64Array(THUMB * THUMB);
  for (let ty = 0; ty < THUMB; ty++) {
    const y0 = Math.floor((ty * frame.height) / THUMB);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * frame.height) / THUMB));
    for (let tx = 0; tx < THUMB; tx++) {
      const x0 = Math.floor((tx * frame.width) / THUMB);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * frame.width) / THUMB));
      let sum = 0;
      let n = 0;
      for (let y = y0; y < y1 && y < frame.height; y++) {
        for (let x = x0; x < x1 && x < frame.width; x++) {
          const i = (y * frame.width + x) * 4;
          sum +=
            0.2126 * (frame.data[i] ?? 0) +
            0.7152 * (frame.data[i + 1] ?? 0) +
            0.0722 * (frame.data[i + 2] ?? 0);
          n++;
        }
      }
      out[ty * THUMB + tx] = n === 0 ? 0 : sum / n;
    }
  }
  return out;
}

function distance(a: Float64Array, b: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  return sum / a.length / 255;
}

/**
 * Picks `count` frames from a decoded clip. A looping cycle loops back to its first frame, which is
 * not taken twice; a one-shot action (`loop: false`) is taken evenly over the whole clip, from its
 * first frame to its last.
 */
export function chooseCycleFrames(
  frames: Raster[],
  count: number,
  options: { bounded: boolean; loop?: boolean },
): CycleChoice {
  const n = frames.length;
  const loop = options.loop !== false;
  if (!Number.isInteger(count) || count < 2) {
    throw new InputError(`A cycle needs at least 2 frames, got ${count}.`);
  }
  const needed = loop ? count + 1 : count;
  if (n < needed) {
    throw new InputError(
      `The clip has ${n} frames; a ${count}-frame ${loop ? "cycle" : "action"} needs at least ${needed}.`,
    );
  }
  const thumbs = frames.map(thumbnail);
  const first = thumbs[0] as Float64Array;
  if (!loop) {
    const frames = Array.from({ length: count }, (_, i) => Math.round((i * (n - 1)) / (count - 1)));
    const seamDistance = distance(first, thumbs[n - 1] as Float64Array);
    return { sourceFrames: n, period: n - 1, bounded: options.bounded, loop, seamDistance, frames };
  }
  let start = 0;
  let period: number;
  let seamDistance: number;
  if (options.bounded) {
    period = n - 1;
    seamDistance = distance(first, thumbs[n - 1] as Float64Array);
  } else {
    // A loop is a pair of frames (start, end) at least `count` apart where the clip moves alike:
    // its seam is the mean distance of start to end and of the frames after each, so a pose the
    // motion passes going the other way (a leg swinging back) is no seam. The end is a local
    // minimum of the seam, and the clip moves DEPARTURE away from the start pose in between. Of
    // the loops whose seam is within SEAM_SLACK of the closest one, the shortest wins, then the
    // earliest (the key pose first when it loops), so a clip that holds several strides yields one
    // stride, not two, and the still frames a clip opens with are skipped.
    // A low-motion clip (a figure bobbing a few pixels) that never moves DEPARTURE is looped
    // again at its own scale: it must leave its pose by half its largest move, and seams within
    // SEAM_SLACK_SHARE of that move count as equal. A clip with a loop at full scale keeps it.
    const loops: { start: number; end: number; seam: number; left: number }[] = [];
    let motion = 0;
    for (let a = 0; a + count <= n - 2; a++) {
      const pose = thumbs.map((t, b) => (b > a ? distance(thumbs[a] as Float64Array, t) : 0));
      const seam = pose.map((d, b) =>
        b > a && b < n - 1
          ? (d + distance(thumbs[a + 1] as Float64Array, thumbs[b + 1] as Float64Array)) / 2
          : 0,
      );
      let peak = 0;
      for (let b = a + 1; b <= n - 2; b++) {
        const here = seam[b] as number;
        peak = Math.max(peak, pose[b] as number);
        if (b - a < count) continue;
        const isMinimum =
          here <= (seam[b - 1] as number) && (b === n - 2 || here <= (seam[b + 1] as number));
        if (isMinimum)
          loops.push({ start: a, end: b, seam: here, left: peak - (pose[b] as number) });
      }
      motion = Math.max(motion, peak);
    }
    const choose = (departure: number, slack: number) => {
      const moving = loops.filter((l) => l.left >= departure);
      const best = Math.min(...moving.map((l) => l.seam));
      // Array.prototype.sort is stable, so equal loops keep the earlier start.
      return moving
        .filter((l) => l.seam <= best + slack)
        .sort((x, y) => x.end - x.start - (y.end - y.start))[0];
    };
    const pick =
      choose(DEPARTURE, SEAM_SLACK) ??
      (motion > 0 ? choose(motion / 2, motion * SEAM_SLACK_SHARE) : undefined);
    // A clip that never returns to any pose, or never moves, is taken whole, less its last frame.
    start = pick?.start ?? 0;
    period = pick ? pick.end - pick.start : n - 1;
    seamDistance = pick?.seam ?? distance(first, thumbs[n - 1] as Float64Array);
  }
  const chosen = Array.from({ length: count }, (_, i) => start + Math.round((i * period) / count));
  return { sourceFrames: n, period, bounded: options.bounded, loop, seamDistance, frames: chosen };
}

/** Lays equal-size frames out in reading order on a grid with an opaque background gutter. */
export function joinSheet(
  frames: Raster[],
  columns: number,
  gutter: number,
  background: [number, number, number],
): Raster {
  const first = frames[0];
  if (!first) throw new InputError("A sheet needs at least one frame.");
  if (frames.some((f) => f.width !== first.width || f.height !== first.height)) {
    throw new InputError("All frames in a sheet must have the same size.");
  }
  const rows = Math.ceil(frames.length / columns);
  const sheet = createRaster(
    columns * first.width + (columns + 1) * gutter,
    rows * first.height + (rows + 1) * gutter,
  );
  for (let i = 0; i < sheet.data.length; i += 4) {
    sheet.data[i] = background[0];
    sheet.data[i + 1] = background[1];
    sheet.data[i + 2] = background[2];
    sheet.data[i + 3] = 255;
  }
  frames.forEach((frame, index) => {
    const ox = gutter + (index % columns) * (first.width + gutter);
    const oy = gutter + Math.floor(index / columns) * (first.height + gutter);
    for (let y = 0; y < frame.height; y++) {
      const src = y * frame.width * 4;
      sheet.data.set(
        frame.data.subarray(src, src + frame.width * 4),
        ((oy + y) * sheet.width + ox) * 4,
      );
    }
  });
  return sheet;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** The per-channel median of the frame's 1-px border. */
export function borderColour(frame: Raster): [number, number, number] {
  const channels: number[][] = [[], [], []];
  for (let y = 0; y < frame.height; y++) {
    for (let x = 0; x < frame.width; x++) {
      if (x !== 0 && y !== 0 && x !== frame.width - 1 && y !== frame.height - 1) continue;
      const i = (y * frame.width + x) * 4;
      for (let c = 0; c < 3; c++) channels[c]?.push(frame.data[i + c] ?? 0);
    }
  }
  return [median(channels[0] ?? []), median(channels[1] ?? []), median(channels[2] ?? [])];
}
