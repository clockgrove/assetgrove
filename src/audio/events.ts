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

// A single pebble can dominate a block. Take the median of five before
// smoothing so neither a click nor a momentary dip defines an impact.
function envelope(samples: Float64Array, block: number) {
  const levels = Array.from({ length: Math.ceil(samples.length / block) }, (_, i) =>
    power(samples.subarray(i * block, (i + 1) * block)),
  );
  const robust = levels.map(
    (x, i) =>
      [levels[i - 2] ?? 0, levels[i - 1] ?? 0, x, levels[i + 1] ?? 0, levels[i + 2] ?? 0].sort(
        (a, b) => a - b,
      )[2]!,
  );
  return robust.map((x, i) => (robust[i - 1] ?? x) + 2 * x + (robust[i + 1] ?? x));
}

export function splitEvents(samples: Float64Array, rate: number) {
  const block = Math.max(1, Math.round(rate * 0.01));
  const levels = envelope(samples, block);
  const peaks: number[] = [];
  // Require a valley well below BOTH adjacent peaks. Compare locally so a
  // quiet footfall survives even when its neighbour is many times louder.
  let valley = 0;
  for (let i = 0; i < levels.length; i++) {
    const level = levels[i]!;
    if (level < levels[valley]!) valley = i;
    if (!level || level < (levels[i - 1] ?? 0) || level <= (levels[i + 1] ?? 0)) continue;
    const peak = peaks.at(-1);
    if (
      peak === undefined ||
      (i - peak >= 15 && levels[valley]! * 5 < Math.min(levels[peak]!, level))
    ) {
      peaks.push(i);
    } else if (level >= levels[peak]!) peaks[peaks.length - 1] = i;
    else continue;
    valley = i;
  }
  if (peaks.length < 2)
    throw new InputError(
      "No separate events found. Use the whole-take group by omitting voiceGroup.events.",
    );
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

function gapBounds(pace: number, variation = 1) {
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
  // Keep one extra candidate to cover a shared pause near the end.
  lookAhead = false,
) {
  const pace = rate * (gaps.minGapS + random() * (gaps.maxGapS - gaps.minGapS));
  const variation = gaps.variation ?? 1;
  const { min, max } = gapBounds(pace, variation);
  let previous = -1;
  let lastGap = -1;
  while (start < frames || lookAhead) {
    // Draw from all indices except the preceding one, without retries.
    let index = Math.floor(random() * (previous < 0 ? count : count - 1));
    if (previous >= 0 && index >= previous) index++;
    yield { start, index, pace, pitch: 0.96 + random() * 0.08, gain: 0.85 + random() * 0.3 };
    if (start >= frames) return;
    previous = index;
    // Squaring favours shorter gaps, offsetting the longer side and rare pauses.
    const offset = random() < 0.04 ? 1 + random() * 0.5 : 1.4 * random() ** 2 - 0.5;
    let gap = Math.round(pace * (1 + variation * offset));
    if (gap === lastGap) gap += gap < max ? 1 : -1;
    lastGap = Math.max(min, gap);
    start += lastGap;
  }
}

type Impact = { start: number; length: number; pace: number };

// Merge the timelines in order. When everyone's resting, bring one pending
// step forward only as far as both its neighbouring intervals allow.
export function coverPauses(parts: Impact[][], variation: number, frames: number) {
  const pending = parts.map((hits) => ({ hits, index: 0 }));
  let covered = 0;
  while (pending.length && covered < frames) {
    let first = pending[0]!;
    for (const part of pending) {
      if (part.hits[part.index]!.start < first.hits[first.index]!.start) first = part;
    }
    if (first.hits[first.index]!.start > covered) {
      for (const part of pending) {
        const { hits, index } = part;
        const hit = hits[index]!;
        const previous = hits[index - 1];
        const next = hits[index + 1];
        if (!previous) continue;
        const { min, max } = gapBounds(hit.pace, variation);
        const start = Math.max(
          covered - Math.floor(hit.length / 5),
          previous.start + min,
          next && next.start < frames ? next.start - max : 0,
        );
        if (start > covered) continue;
        hit.start = start;
        first = part;
        break;
      }
    }
    const hit = first.hits[first.index++]!;
    covered = Math.max(covered, hit.start + hit.length);
    if (first.index === first.hits.length) pending.splice(pending.indexOf(first), 1);
  }
}
