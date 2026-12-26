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
  // Short effects still need one full measurement block.
  const block = Math.ceil(rate * 0.4);
  if (channels[0]!.length >= block) return integratedLoudness(channels, rate);
  return integratedLoudness(
    channels.map((channel) => {
      const padded = new Float64Array(block);
      padded.set(channel);
      return padded;
    }),
    rate,
  );
}

/** Colour this decoded part in place and return one gain for both channels. */
export function placeDirection(channels: Float64Array[], rate: number, direction: Direction) {
  if (direction === "front") return 1;
  const before = loudness(channels, rate);
  const taps = reflections[direction].map(([ms, gain]) => ({
    delay: Math.round((rate * ms) / 1000),
    gain,
  }));
  // Walk backwards so every tap reads the original sound. Keep the exact
  // duration used for scheduling, ducking and captions.
  for (const channel of channels) {
    for (let i = channel.length - 1; i >= 0; i--) {
      let sample = channel[i]!;
      for (const { delay, gain } of taps) {
        if (i >= delay) sample += channel[i - delay]! * gain;
      }
      channel[i] = sample;
    }
  }
  const after = loudness(channels, rate);
  return before === null || after === null ? 1 : 10 ** ((before - after) / 20);
}
