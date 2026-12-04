/**
 * Review records /2 (#476): anchors on a version (a frame range, an atlas cell, a time range), their
 * structural checks and the bounds check against a version's extent.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { anchorMembers, anchorOf, checkAnchor } from "../../src/library/extent.ts";
import type { VersionExtent } from "../../src/library/extent.ts";
import {
  appendAnnotation,
  appendVersion,
  emptyReview,
  parseReview,
  versionStatus,
  writeReview,
} from "../../src/library/review.ts";

const V1 = "a".repeat(64);

test("a frame range, an atlas cell and a time range are stored against the exact version and read back", () => {
  let record = emptyReview("asset://grove/walk/review");
  record = appendVersion(record, { sha256: V1, at: "2026-11-20T10:00:00.000Z" });
  const anchor = {
    frames: { from: 2, to: 5 },
    cell: { column: 1, row: 0 },
    time: { start: 0.5, end: 1.25 },
  };
  record = appendAnnotation(record, {
    type: "Annotation",
    motivation: "commenting",
    created: "2026-11-20T11:00:00.000Z",
    target: { source: "walk.png", "ag:version": V1, ...anchorMembers(anchor) },
  });
  const read = parseReview(writeReview(record), "walk.review.json");
  const target = read.annotations[0]!.target as Record<string, unknown>;
  assert.equal(target["ag:version"], V1);
  assert.deepEqual(target["ag:frames"], { from: 2, to: 5 });
  assert.deepEqual(target["ag:cell"], { column: 1, row: 0 });
  assert.deepEqual(target["selector"], {
    type: "FragmentSelector",
    conformsTo: "http://www.w3.org/TR/media-frags/",
    value: "t=0.5,1.25",
  });
  assert.deepEqual(anchorOf(target), anchor);
});

test("a malformed anchor is refused naming the selector", () => {
  const base = emptyReview("asset://grove/walk/review");
  const note = (target: Record<string, unknown>) =>
    appendAnnotation(base, {
      type: "Annotation",
      motivation: "commenting",
      created: "2026-11-20T11:00:00.000Z",
      target: { source: "walk.png", "ag:version": V1, ...target },
    });
  assert.throws(
    () => note({ "ag:frames": { from: 5, to: 2 } }),
    /ag:frames needs from at or before to/,
  );
  assert.throws(() => note({ "ag:frames": { from: -1, to: 2 } }), /ag:frames\.from/);
  assert.throws(() => note({ "ag:cell": { column: 1.5, row: 0 } }), /ag:cell\.column/);
  const time = (value: string) =>
    note({
      selector: {
        type: "FragmentSelector",
        conformsTo: "http://www.w3.org/TR/media-frags/",
        value,
      },
    });
  assert.throws(
    () => time("t=3,1"),
    /selector "t=3,1": a time range needs its end after its start/,
  );
  assert.throws(() => time("t=abc"), /selector "t=abc" is not a media-fragment time range/);
  assert.doesNotThrow(() => time("t=npt:1,3"));
});

test("an anchor outside the version names the selector and the valid range", () => {
  const strip: VersionExtent = {
    version: 2,
    image: { width: 128, height: 32 },
    layout: { frames: 4, columns: 4, rows: 1 },
  };
  assert.throws(
    () => checkAnchor({ frames: { from: 2, to: 9 } }, strip, "walk"),
    /^InputError: ag:frames 2-9 is outside version 2 of walk: valid frames are 0-3$/,
  );
  assert.throws(
    () => checkAnchor({ cell: { column: 4, row: 0 } }, strip, "walk"),
    /ag:cell 4,0 is outside version 2 of walk: valid cells are columns 0-3, rows 0-0/,
  );
  assert.doesNotThrow(() =>
    checkAnchor({ frames: { from: 0, to: 3 }, cell: { column: 3, row: 0 } }, strip, "walk"),
  );
  assert.throws(
    () => checkAnchor({ time: { start: 0, end: 1 } }, strip, "walk"),
    /selector t= needs a duration, but version 2 of walk has none/,
  );
  const track: VersionExtent = { version: 1, duration: 2.5 };
  assert.throws(
    () => checkAnchor({ time: { start: 1, end: 3 } }, track, "chime"),
    /selector t=1,3 is outside version 1 of chime: the valid time range is 0-2.5 s/,
  );
  assert.doesNotThrow(() => checkAnchor({ time: { start: 1, end: 2.5 } }, track, "chime"));
  assert.throws(
    () => checkAnchor({ frames: { from: 0, to: 0 } }, track, "chime"),
    /ag:frames needs an image, but version 1 of chime has none/,
  );
});
