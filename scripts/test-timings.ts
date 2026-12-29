import { relative, sep } from "node:path";
import type { TestEvent } from "node:test/reporters";

/** A second Node reporter, so profiling keeps the usual pass/fail output. */
export default async function* timings(events: AsyncIterable<TestEvent>) {
  const times = new Map<string, number>();
  for await (const { type, data } of events) {
    if (type !== "test:summary" || !data.file || !data.success) continue;
    const path = relative(process.cwd(), data.file).split(sep).join("/");
    times.set(path, Math.max(1, Math.round(data.duration_ms)));
  }
  yield JSON.stringify(
    Object.fromEntries([...times].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    null,
    2,
  ) + "\n";
}
