// test/areas.json (issue #567) maps every test file (scripts/test-coverage.ts) to exactly one area.
//
//   node scripts/test-areas.ts    prints each unmapped, doubly mapped or stale file and exits 1
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { testFiles } from "./test-coverage.ts";

export const AREAS = ["money-trust", "library", "images-3d", "audio", "surfaces", "packs"];

export function areaProblems(root: string): string[] {
  const areas = JSON.parse(readFileSync(join(root, "test", "areas.json"), "utf8")) as Record<
    string,
    string[]
  >;
  const problems = Object.keys(areas)
    .filter((area) => !AREAS.includes(area))
    .map((area) => `${area}: not an area (${AREAS.join(", ")})`);
  const owners = new Map<string, string[]>();
  for (const [area, files] of Object.entries(areas)) {
    for (const file of files) owners.set(file, [...(owners.get(file) ?? []), area]);
  }
  const files = testFiles(root);
  for (const file of [...new Set([...files, ...owners.keys()])].sort()) {
    const of = owners.get(file) ?? [];
    if (!files.includes(file)) problems.push(`${file}: mapped but not a test file`);
    else if (of.length === 0) problems.push(`${file}: in no area`);
    else if (of.length > 1) problems.push(`${file}: in more than one area (${of.join(", ")})`);
  }
  return problems;
}

if (import.meta.main) {
  const problems = areaProblems(process.cwd());
  for (const problem of problems) console.error(problem);
  process.exit(problems.length > 0 ? 1 : 0);
}
