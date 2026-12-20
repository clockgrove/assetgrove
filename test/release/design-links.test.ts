import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../fixtures/git.ts";

const ROOT = join(import.meta.dirname, "../..");
const REFERENCE = "docs/decisions.md";
const TEXT = /\.(md|ts|json|gd|yml)$/;
const LINK = /decisions\.md#([^\s)"'`>\]]+)|\]\(#([^\s)]+)\)/g;

function headings(text: string): string[] {
  let fence = false;
  return text.split(/\r?\n/).flatMap((line) => {
    if (/^ {0,3}(`{3,}|~{3,})/.test(line)) fence = !fence;
    const match = fence ? null : /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    return match ? [match[1]!] : [];
  });
}

function slugs(titles: string[]): Set<string> {
  const seen = new Map<string, number>();
  return new Set(
    titles.map((title) => {
      const base = title
        .toLowerCase()
        .replace(/[^\p{L}\p{N} _-]/gu, "")
        .replace(/ /g, "-");
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      return n ? `${base}-${n}` : base;
    }),
  );
}

test("every link into docs/decisions.md resolves, and no heading carries a date or issue number", () => {
  const reference = readFileSync(join(ROOT, REFERENCE), "utf8");
  const titles = headings(reference);
  const valid = slugs(titles);
  const files = git(ROOT, ["ls-files"])
    .split("\n")
    .filter(
      (f) =>
        TEXT.test(f) &&
        !f.startsWith("docs/examples/") &&
        (!f.startsWith("bench/") || /^bench\/[^/]+\/README\.md$/.test(f)),
    );
  const broken: string[] = [];
  for (const file of files) {
    const lines = readFileSync(join(ROOT, file), "utf8").split(/\r?\n/);
    lines.forEach((line, index) => {
      for (const m of line.matchAll(LINK)) {
        const anchor = m[1] ?? (file === REFERENCE ? m[2] : undefined);
        if (anchor !== undefined && !valid.has(anchor))
          broken.push(`${file}:${index + 1} ${anchor}`);
      }
    });
  }
  const dated = titles.filter((t) => /\d{4}-\d{2}-\d{2}|#\d+/.test(t));
  assert.deepEqual({ broken, dated }, { broken: [], dated: [] });
});
