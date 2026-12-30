/**
 * Writes order after the record's latest stamp, a pick re-checks under the lock, one lock guards a
 * library outside Git, and candidate annotations queue.
 */

import assert from "node:assert/strict";

import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { commitTargetWrite, prepareTargetWrite, writeToTarget } from "../../src/handoff.ts";
import type { TargetWrite } from "../../src/handoff.ts";
import { createRaster, encodePng } from "../../src/image/raster.ts";

import { annotateCandidate, locateCandidate } from "../../src/library/actions.ts";

import { nextStamp, parseReview } from "../../src/library/review.ts";
import type { ReviewRecord } from "../../src/library/review.ts";
import { libraryConfig } from "../../src/library/write.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";

import type { Provenance } from "../../src/types.ts";
import { shelterSpec, syntheticProfile } from "../fixtures/synthetic.ts";

const provenance: Provenance = {
  digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
  generator: "sprite-strip",
  route: "scripted",
  models: ["model-a"],
  prompt: "a fern",
  parameters: {},
  requestIds: [],
  referenceHashes: [],
  bibleVersion: "synthetic-1",
  license: "MIT",
  providerTerms: [],
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:01.000Z",
  costUsd: 0,
  calls: [],
};

const FIELDS = {
  frames: { width: 16, height: 8, count: 4, durationMs: 120 },
  anchor: { x: 8, y: 8 },
  bounds: { x: 0, y: 0, width: 16, height: 8 },
};

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A 64x8 strip whose first pixel is `red`: each value is a different version's bytes. */
function strip(red: number): Uint8Array {
  const raster = createRaster(64, 8);
  raster.data[0] = red;
  raster.data[3] = 255;
  return encodePng(raster);
}

interface Library {
  targetDir: string;
  profile: ReturnType<typeof syntheticProfile>;
  media: string;
  card: string;
  reviewPath: string;
  root: string;
  /** A hand-off of the strip `red`, as a pick of run r1's candidate c1. */
  write(red: number, extra?: Partial<TargetWrite>): TargetWrite;
}

/** A library in a directory with no Git above it, holding the strip `red` as version 1. */
async function library(red = 10): Promise<Library> {
  const targetDir = await mkdtemp(join(realpathSync(tmpdir()), "assetgrove-clock-"));
  const profile = syntheticProfile({ handoff: [{ preset: "manifest" }] as never });
  delete profile.validator;
  const write = (value: number, extra: Partial<TargetWrite> = {}): TargetWrite => ({
    profile,
    spec: shelterSpec,
    bibleVersion: "v1",
    output: { bytes: strip(value), mediaType: "image/png", extension: "png", fields: FIELDS },
    provenance,
    run: { runId: "r1", candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" },
    targetDir,
    ...extra,
  });
  await writeToTarget(write(red));
  // The run that made the asset, as adopt renders from it.
  const runDir = join(targetDir, ".assetgrove/runs/r1");
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "run.json"),
    JSON.stringify({
      runId: "r1",
      profile,
      spec: shelterSpec,
      bibleVersion: "v1",
      candidates: [
        { id: "c1", fields: FIELDS, provenance, mediaType: "image/png", extension: "png" },
      ],
    }),
  );
  return {
    targetDir,
    profile,
    media: join(targetDir, "assets/source/fern/shelter.png"),
    card: join(targetDir, "assets/source/fern/fern-shelter.md"),
    reviewPath: join(targetDir, "assets/source/fern/fern-shelter.review.json"),
    root: libraryConfig(profile, targetDir).root,
    write,
  };
}

const readRecord = async (lib: Library): Promise<ReviewRecord> =>
  parseReview(await readFile(lib.reviewPath, "utf8"), lib.reviewPath);

test("two picks prepared against the same replaced version: the second commit is version_changed and writes no file", async () => {
  const lib = await library(10);
  const first = (await readRecord(lib)).versions[0]!.sha256;
  const one = await prepareTargetWrite(lib.write(60, { replaces: first }));
  const two = await prepareTargetWrite(lib.write(90, { replaces: first }));
  await commitTargetWrite(one);
  const media = await readFile(lib.media);
  const record = await readFile(lib.reviewPath, "utf8");
  await assert.rejects(
    commitTargetWrite(two),
    (error: Error & { code?: string }) => error.code === "version_changed",
  );
  assert.deepEqual(await readFile(lib.media), media);
  assert.equal(await readFile(lib.reviewPath, "utf8"), record);
  assert.equal((await readRecord(lib)).versions.length, 2);
});

test("two annotations of one candidate started at once both land in its record", async () => {
  const runDir = mkdtempSync(join(realpathSync(tmpdir()), "assetgrove-candidate-"));
  const file = "c1.png";
  const bytes = strip(10);
  writeFileSync(join(runDir, file), bytes);
  writeFileSync(
    join(runDir, "run.json"),
    JSON.stringify({
      runId: "r1",
      candidates: [{ id: "c1", file, sha256: sha256(bytes) }],
    }),
  );
  const location = await locateCandidate(runDir, "c1");
  await mkdir(join(runDir, "reviews"), { recursive: true });
  const annotate = (value: string) =>
    annotateCandidate(location, (record) => ({
      type: "Annotation",
      motivation: "commenting",
      created: nextStamp(record),
      body: [{ type: "TextualBody", purpose: "commenting", value }],
      target: { source: `../${file}`, "ag:version": location.sha256 },
    }));
  await Promise.all([annotate("first"), annotate("second"), annotate("third")]);
  const record = parseReview(await readFile(location.reviewPath, "utf8"), location.reviewPath);
  const values = record.annotations.flatMap((a) =>
    (Array.isArray(a.body) ? a.body : []).map((b) => (b as { value: string }).value),
  );
  assert.deepEqual(values.sort(), ["first", "second", "third"]);
});
