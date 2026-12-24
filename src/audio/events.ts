import { z } from "zod";
import { InputError } from "../errors.ts";

export const eventSchema = z
  .strictObject({
    minGapS: z.number().min(0.05).max(30),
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

/** Bridge short dips inside an impact and keep a quiet margin at each cut. */
export function splitEvents(samples: Float64Array, rate: number) {
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  const floor = peak * 0.03;
  const quiet = Math.ceil(rate * 0.04);
  const margin = Math.round(rate * 0.005);
  const events: Float64Array[] = [];
  let start = -1;
  let last = -1;
  for (let i = 0; i <= samples.length; i++) {
    if (i < samples.length && Math.abs(samples[i]!) > floor) {
      if (start < 0) start = i;
      last = i;
    } else if (start >= 0 && (i === samples.length || i - last >= quiet)) {
      events.push(samples.subarray(Math.max(0, start - margin), last + 1 + margin));
      start = -1;
    }
  }
  if (events.length < 2)
    throw new InputError(
      "No separate events found. Use the whole-take group by omitting voiceGroup.events.",
    );
  return events;
}

export function* eventPlan(
  gaps: z.infer<typeof eventSchema>,
  count: number,
  rate: number,
  frames: number,
  start: number,
  random: () => number,
) {
  const min = Math.ceil(gaps.minGapS * rate);
  const max = Math.floor(gaps.maxGapS * rate);
  if (min >= max) throw new InputError("Allow at least two frame intervals for event gaps");
  let previous = -1;
  let lastGap = -1;
  while (start < frames) {
    // Draw from all indices except the preceding one, without retries.
    let index = Math.floor(random() * (previous < 0 ? count : count - 1));
    if (previous >= 0 && index >= previous) index++;
    yield { start, index, pitch: 0.96 + random() * 0.08, gain: 0.85 + random() * 0.3 };
    previous = index;
    let gap = min + Math.floor(random() * (max - min + Number(lastGap < 0)));
    if (lastGap >= 0 && gap >= lastGap) gap++;
    lastGap = gap;
    start += gap;
  }
}
