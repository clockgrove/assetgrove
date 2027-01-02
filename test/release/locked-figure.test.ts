import assert from "node:assert/strict";
import { test } from "node:test";
import { loadBible } from "../../src/bible.ts";
import { styleBibleOf } from "../../src/bible-view.ts";
import { protectedFields } from "../../src/policy/brief.ts";
import { styleNotes } from "../../src/request.ts";
import { pieceLine } from "../../src/sheet/pieces.ts";
import { turnaroundPrompt } from "../../src/turnaround.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("a lock without a kind gives the same requests as an explicit character", async () => {
  const doc = await loadBible(await syntheticBibleMd(await syntheticWorld()));
  doc.data.identities["fern"] = {
    version: "1",
    approved: true,
    turnaround: "refs/fern-turnaround.png",
    signatureFeatures: ["fern"],
    palette: ["#000000"],
  };
  const requests = () => {
    const bible = styleBibleOf(doc);
    const spec = { kind: "sprite-strip", subject: "fern", assetId: "idle" };
    return [
      pieceLine(spec, bible),
      styleNotes(spec, bible, "frame"),
      protectedFields(doc.data, [], "fern"),
      turnaroundPrompt(bible, "fern", 1, 1, 1),
    ];
  };
  const implicit = requests();
  doc.data.identities["fern"].kind = "character";
  assert.deepEqual(implicit, requests());
});
