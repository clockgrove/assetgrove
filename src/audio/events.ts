import { z } from "zod";
import { InputError } from "../errors.ts";

export const eventSchema = z
  .strictObject({
    minGapS: z.number().min(0.05).max(30),
    variation: z.number().min(0.01).max(1).default(1),
    maxGapS: z.number().min(0.05).max(30),
  })
  .refine((g) => g.minGapS < g.maxGapS, "Use an increasing range of event gaps");

// One private stream per render, independent of other jobs and the wall clock.
export function randomStream(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

type Settings = z.input<typeof eventSchema>;

function power(samples: Float64Array) {
  let sum = 0;
  for (const x of samples) sum += x * x;
  return sum / samples.length;
}

// A single pebble can dominate a block. Take the median of three before
// smoothing so neither a click nor a momentary dip defines an impact.
function envelope(samples: Float64Array, block: number) {
  const levels = Array.from({ length: Math.ceil(samples.length / block) }, (_, i) =>
    power(samples.subarray(i * block, (i + 1) * block)),
  );
  const robust = levels.map((x, i) => {
    const a = levels[i - 1] ?? x;
    const b = levels[i + 1] ?? x;
    return Math.max(Math.min(a, b), Math.min(x, Math.max(a, b)));
  });
  return robust.map((x, i) => (robust[i - 1] ?? x) + 2 * x + (robust[i + 1] ?? x));
}

export function splitEvents(samples: Float64Array, rate: number) {
  const block = Math.max(1, Math.round(rate * 0.01));
  const levels = envelope(samples, block);
  const peaks: number[] = [];
  // Require a valley well below BOTH adjacent peaks. Compare locally so a
  // quiet footfall survives even when its neighbour is many times louder.
  let peak = 0;
  let valley = 0;
  for (let i = 1; i < levels.length; i++) {
    if (levels[i]! < levels[valley]!) valley = i;
    if (levels[valley]! * 5 < Math.min(levels[peak]!, levels[i]!) && i - peak >= 15) {
      peaks.push(peak);
      peak = valley = i;
    } else if (levels[i]! > levels[peak]!) peak = valley = i;
  }
  if (!peaks.length)
    throw new InputError(
      "No separate events found. Use the whole-take group by omitting voiceGroup.events.",
    );
  peaks.push(peak);
  const fade = Math.round(rate * 0.005);
  let start = 0;
  return peaks.map((at, i) => {
    const next = peaks[i + 1];
    let end = samples.length;
    if (next !== undefined) {
      let low = at;
      for (let j = at + 1; j < next; j++) if (levels[j]! < levels[low]!) low = j;
      end = low * block + Math.floor(block / 2);
    }
    // Drop only digital silence beyond the fade margins.
    let first = start,
      last = end;
    while (first < last && samples[first] === 0) first++;
    while (last > first && samples[last - 1] === 0) last--;
    const hit = samples.slice(Math.max(start, first - fade), Math.min(end, last + fade));
    start = end;
    for (let j = 0; j < Math.min(fade, hit.length / 2); j++) {
      hit[j]! *= j / fade;
      hit[hit.length - 1 - j]! *= j / fade;
    }
    const gain = 0.1 / Math.sqrt(power(hit));
    for (let j = 0; j < hit.length; j++) hit[j]! *= gain;
    return hit;
  });
}

export function gapBounds(pace: number, variation = 1) {
  return {
    min: Math.max(1, Math.round(pace * (1 - 0.5 * variation))),
    max: Math.round(pace * (1 + 1.5 * variation)),
  };
}

export function* eventPlan(
  gaps: Settings,
  count: number,
  rate: number,
  frames: number,
  start: number,
  random: () => number,
) {
  const pace = rate * (gaps.minGapS + random() * (gaps.maxGapS - gaps.minGapS));
  const variation = gaps.variation ?? 1;
  const { min, max } = gapBounds(pace, variation);
  let previous = -1;
  let lastGap = -1;
  while (start < frames) {
    // Draw from all indices except the preceding one, without retries.
    let index = Math.floor(random() * (previous < 0 ? count : count - 1));
    if (previous >= 0 && index >= previous) index++;
    yield { start, index, pace, pitch: 0.96 + random() * 0.08, gain: 0.85 + random() * 0.3 };
    previous = index;
    // Squaring favours shorter gaps, offsetting the longer side and rare pauses.
    const offset = random() < 0.04 ? 1 + random() * 0.5 : 1.4 * random() ** 2 - 0.5;
    let gap = Math.round(pace * (1 + variation * offset));
    if (gap === lastGap) gap += gap < max ? 1 : -1;
    lastGap = Math.max(min, gap);
    start += lastGap;
  }
}
