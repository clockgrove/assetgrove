import kWeighting from "@audio/weighting-k";
import { integratedLoudness } from "./loudness.ts";

export const directions = ["front", "back", "above", "below"] as const;
type Direction = (typeof directions)[number];

// Delay in milliseconds and signed amplitude. A close inverted reflection
// brightens the overhead sound. Longer positive returns reinforce the lows.
const reflections = {
  above: [[1.5, -0.55]],
  below: [[5, 0.6]],
  back: [
    [16, 0.45],
    [24, 0.3],
  ],
} as const;

function loudness(channels: Float64Array[], rate: number) {
  const measured = integratedLoudness(channels, rate);
  if (measured !== null) return measured;
  // Short or very quiet parts can fall outside the meter's gates. Use
  // the same K-weighted power without gating, including the LUFS offset.
  const power = kWeighting.ms(channels, { fs: rate }).reduce((sum, x) => sum + x, 0);
  return power > 0 ? -0.691 + 10 * Math.log10(power) : null;
}

/** Colour this decoded part in place and return one gain for both channels. */
export function placeDirection(channels: Float64Array[], rate: number, direction: Direction) {
  if (direction === "front") return 1;
  const before = loudness(channels, rate);
  // Fit even the last return into the first half of a short impact.
  const framesPerMs = Math.min(rate / 1000, channels[0]!.length / 48);
  const taps = reflections[direction].map(([ms, gain]) => ({
    delay: Math.max(1, Math.round(framesPerMs * ms)),
    gain,
  }));
  // A fixed reflection only shifts the phase of a level-matched sine.
  // Give sustained tones a shared, direction-specific pulse in both ears.
  const pulseHz = { below: 2, back: 5, above: 8 }[direction];
  const step = (2 * Math.PI * pulseHz) / rate;
  // Walk backwards so every tap reads the original sound. Keep the exact
  // duration used for scheduling, ducking and captions.
  for (const channel of channels) {
    for (let i = channel.length - 1; i >= 0; i--) {
      let sample = channel[i]!;
      for (const { delay, gain } of taps) {
        if (i >= delay) sample += channel[i - delay]! * gain;
      }
      channel[i] = sample * (1 + 0.22 * Math.sin(step * i));
    }
  }
  const after = loudness(channels, rate);
  return before === null || after === null ? 1 : 10 ** ((before - after) / 20);
}
