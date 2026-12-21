import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempProject } from "@clockgrove/assetgrove/testing";
import { createLibraryReader } from "../../../src/search/reader.ts";
import { searchSlot } from "../src/extension.ts";
import { writeLibrary } from "./helpers/core-library.ts";
import { searchContext } from "./helpers/project.ts";

test("declared origins persist through real Lance filters, evidence edits and rebuild", async (t) => {
  const project = tempProject();
  t.after(() => project.close());
  writeLibrary(project.dir);
  const path = join(project.dir, "assets", "lantern.md");
  const card = readFileSync(path, "utf8");
  const origin = {
    kind: "human-made",
    declaredKind: "human-made",
    evidence: "I drew this synthetic lantern by hand.",
    source: "https://example.invalid/lantern",
    license: "Only the supplied synthetic grant applies",
    digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/digitalCreation",
  };
  const writeOrigin = () =>
    writeFileSync(
      path,
      card.replace("\nresource:", `\norigin: ${JSON.stringify(origin)}\nresource:`),
    );
  writeOrigin();
  const reader = await createLibraryReader({
    dir: project.dir,
    stateDir: project.stateDir,
    settings: { folders: [], candidates: false },
  });
  const stateOf = (name: string) =>
    searchContext(reader, project.dir, join(project.stateDir, name));
  const ctx = stateOf("origin-index");
  const find = (where: string, c = ctx) => searchSlot.find({ where: [where], limit: 20 }, c);
  const hit = (await find("origin=human-made")).hits;
  assert.equal(hit.length, 1);
  assert.equal(hit[0]!.fields.originEvidence, origin.evidence);
  assert.equal(hit[0]!.fields.originSource, origin.source);
  assert.equal(hit[0]!.fields.originLicense, origin.license);
  assert.equal(hit[0]!.fields.digitalSourceType, origin.digitalSourceType);
  assert.equal((await find(`originLicense=${origin.license}`)).hits.length, 1);
  assert.equal((await find("origin=third-party")).hits.length, 0);
  assert.ok((await find("origin=unknown")).hits.length > 0);
  origin.kind = "ai-generated";
  origin.declaredKind = "third-party";
  origin.evidence = "Original supplied source evidence, unchanged.";
  origin.digitalSourceType =
    "http://cv.iptc.org/newscodes/digitalsourcetype/compositeWithTrainedAlgorithmicMedia";
  writeOrigin();
  const updated = (await find("declaredOrigin=third-party")).hits;
  assert.ok((await find("origin=unknown")).hits.length > 0);
  assert.equal(updated.length, 1);
  assert.equal(updated[0]!.fields.origin, "ai-generated");
  assert.equal(updated[0]!.fields.declaredOrigin, "third-party");
  assert.equal(updated[0]!.fields.originEvidence, origin.evidence);
  assert.equal((await find("origin=human-made")).hits.length, 0);
  assert.deepEqual(
    (await find("declaredOrigin=third-party", stateOf("origin-rebuilt"))).hits,
    updated,
  );
});
