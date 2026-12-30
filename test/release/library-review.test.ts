import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  appendAnnotation,
  appendVersion,
  emptyReview,
  parseReview,
  writeReview,
  type AnnotationInput,
  type ReviewRecord,
} from "../../src/library/review.ts";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);

function edit(
  value: string,
  target: Record<string, unknown>,
  created = "2026-11-22T09:00:00Z",
): AnnotationInput {
  return {
    type: "Annotation",
    motivation: "editing",
    created,
    body: [{ type: "TextualBody", purpose: "editing", value }],
    target: { source: "lantern-porch.png", "ag:version": SHA_A, ...target },
  };
}

function base(): ReviewRecord {
  return appendAnnotation(
    emptyReview("asset://my-game/lantern-porch/review"),
    edit("base", {}, "2026-11-22T08:00:00Z"),
  );
}

/** Joins two branches' edits of one base as Git's union merge driver does: `git merge-file --union`. */
function union(baseText: string, ours: string, theirs: string): string {
  const dir = mkdtempSync(join(tmpdir(), "assetgrove-union-"));
  try {
    const files = { base: baseText, ours, theirs };
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return execFileSync(
      "git",
      ["merge-file", "--union", "-p", join(dir, "ours"), join(dir, "base"), join(dir, "theirs")],
      { encoding: "utf8" },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("two branches' appends join line by line into the union", () => {
  const start = base();
  const x = edit("ours", {}, "2026-11-22T09:00:00Z");
  const y = edit("theirs", {}, "2026-11-22T09:05:00Z");
  const ours = appendAnnotation(start, x);
  const theirs = appendAnnotation(start, y);
  const merged = union(writeReview(start), writeReview(ours), writeReview(theirs));
  assert.throws(() => JSON.parse(merged));
  const parsed = parseReview(merged, "merged.json");
  const expected = appendAnnotation(appendAnnotation(start, x), y);
  assert.equal(parsed.annotations.length, 3);
  assert.deepEqual(parsed, expected);
  const canonical = writeReview(parsed);
  assert.doesNotThrow(() => JSON.parse(canonical));
  assert.equal(canonical, writeReview(expected));

  const v0 = appendVersion(start, { sha256: SHA_A, at: "2026-11-22T08:00:00Z" });
  const va = appendVersion(v0, { sha256: SHA_B, at: "2026-11-22T09:00:00Z" });
  const vb = appendVersion(v0, { sha256: SHA_C, at: "2026-11-22T09:30:00Z" });
  const mergedVersions = parseReview(
    union(writeReview(v0), writeReview(va), writeReview(vb)),
    "merged.json",
  );
  assert.deepEqual(
    mergedVersions.versions.map((v) => v.sha256),
    [SHA_A, SHA_B, SHA_C],
  );
  assert.equal(
    writeReview(mergedVersions),
    writeReview(appendVersion(appendVersion(v0, va.versions[1]!), vb.versions[1]!)),
  );
});
