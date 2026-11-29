/**
 * `node bench/search/bars-changed.ts <base-commit>`: whether the search bench's bars in
 * docs/decisions.md differ between the base commit and the working tree, read by the bench's own
 * parser (`parseBars`). CI's search-bench job runs it when docs/decisions.md is the only search path
 * a change touches. Exits 0 when no bar changed, so the bench is skipped; exits 1 when one did, and
 * on any error, so the bench runs.
 */
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { barsChange, DECISIONS_URL, parseBars } from "./bars.ts";

const base = process.argv[2];
if (!base) {
  console.error("usage: node bench/search/bars-changed.ts <base-commit>");
  process.exit(2);
}
const before = execFileSync("git", ["show", `${base}:docs/decisions.md`], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});
const after = await readFile(DECISIONS_URL, "utf8");
const changed = barsChange(before, after);
if (changed.length === 0) {
  console.log(
    `docs/decisions.md changed, but none of the search bench's ${parseBars(after).length} bars did: the bench is skipped.`,
  );
} else {
  console.log(`The search bench's bars changed (${changed.join(", ")}): the bench runs.`);
  process.exitCode = 1;
}
