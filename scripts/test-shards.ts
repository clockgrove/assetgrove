import { readFileSync } from "node:fs";

export function readTimes(
  path: string | URL = new URL("./test-timings.json", import.meta.url),
): Map<string, number> {
  const times = new Map<string, number>();
  try {
    const data: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (data && typeof data === "object" && !Array.isArray(data)) {
      for (const [file, ms] of Object.entries(data)) {
        if (Number.isSafeInteger(ms) && ms > 0) times.set(file, ms);
      }
    }
  } catch {
    // Measurements are optional. Suite discovery alone decides membership.
  }
  return times;
}

/** Longest processing time first. Path order and lowest part index settle ties on every host. */
export function splitFiles(
  files: string[],
  count: number,
  times: ReadonlyMap<string, number>,
): string[][] {
  const paths = files.map((file) => file.replaceAll("\\", "/")).sort();
  const known = paths.flatMap((file) => times.get(file) ?? []).sort((a, b) => a - b);
  const median = known[Math.floor(known.length / 2)] ?? 1;
  const weight = (file: string) => times.get(file) ?? median;
  const parts = Array.from({ length: count }, () => ({ files: [] as string[], total: 0 }));
  for (const file of paths.sort((a, b) => weight(b) - weight(a))) {
    const lightest = parts.reduce((a, b) => (a.total <= b.total ? a : b));
    lightest.files.push(file);
    lightest.total += weight(file);
  }
  return parts.map((part) => part.files);
}
