import "../fixtures/env.ts";
/**
 * A provenance file named with media is the record of that media: hand-off binds
 * the record to the bytes it writes, and `lod`, `rig`, `look-dev` and `fix-frame` refuse a record
 * that is not the media's own.
 */

import assert from "node:assert/strict";

import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { encodePng } from "../../src/image/raster.ts";

import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../../src/metadata.ts";
import { bindProvenance, callsSha256, checkProvenance } from "../../src/provenance-binding.ts";

import { drawSubject } from "../fixtures/synthetic.ts";

// biome-ignore lint/suspicious/noExplicitAny: untyped provenance fixture
type Doc = Record<string, any>;
function importedStripRecord(calls: unknown[] = [{ operation: "edit", model: "x/y" }]): Doc {
  return {
    generator: "sheet-import",
    route: "import:hand",
    models: ["hand", "x/y"],
    prompt: "imported",
    parameters: {},
    requestIds: [],
    referenceHashes: [],
    bibleVersion: "1",
    license: "MIT",
    providerTerms: [],
    startedAt: "2026-11-08T00:00:00.000Z",
    finishedAt: "2026-11-08T00:00:00.000Z",
    costUsd: 0.04,
    sheet: { tool: "hand" },
    calls,
  };
}

/** checkProvenance over `bytes` at `path` with `record` written as JSON. */
function check(
  path: string,
  bytes: Uint8Array,
  record: Doc,
  provenancePath = `${path}.provenance.json`,
) {
  const text = JSON.stringify(record, null, 2);
  return checkProvenance({
    media: { path, bytes, mediaType: "image/png" },
    provenance: { path: provenancePath, bytes: text, value: record as never },
  });
}

test("a binding must match the media, the record and the marked calls", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "assetgrove-binding-tool-")));
  // This release's hand-off names the sheet tool and the call's model in the mark.
  const bytes = embedDigitalSourceType(
    encodePng(drawSubject(32, 0)),
    "image/png",
    DIGITAL_SOURCE_TYPES.composite,
    { models: ["hand", "x/y"] },
  );
  const path = join(dir, "walk.png");
  await writeFile(path, bytes);
  const record = importedStripRecord();
  await assert.rejects(check(path, bytes, record), { code: "provenance_mismatch" });

  // Bound to the bytes: the sheet tool the mark names is the record's sheet tool, not a call.
  const bound = bindProvenance(record as never, bytes) as unknown as Doc;
  assert.equal((await check(path, bytes, bound)).madeOutsideAssetgrove, undefined);

  const mismatch = { code: "provenance_mismatch" };
  await assert.rejects(check(path, bytes, { ...bound, prompt: "changed" }), mismatch);
  const other = encodePng(drawSubject(64, 0));
  await assert.rejects(check(path, other, bound), mismatch);
  const marked = embedDigitalSourceType(other, "image/png", DIGITAL_SOURCE_TYPES.generated, {
    models: ["x/y"],
    callsSha256: callsSha256(record as never),
  });
  const erased = bindProvenance(importedStripRecord([]) as never, marked);
  await assert.rejects(check(path, marked, erased), mismatch);
});
