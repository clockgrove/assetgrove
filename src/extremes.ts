/**
 * The smallest and largest of a list that grows with a picture's pixels or a model's vertices.
 * `Math.min(...values)` passes each value as an argument, and overflows the stack at about 100,000.
 */
export function smallest(values: Iterable<number>, from = Infinity): number {
  let least = from;
  for (const value of values) if (value < least) least = value;
  return least;
}

export function largest(values: Iterable<number>, from = -Infinity): number {
  let most = from;
  for (const value of values) if (value > most) most = value;
  return most;
}
