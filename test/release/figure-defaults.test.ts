import assert from "node:assert/strict";
import { test } from "node:test";
import { loadBible } from "../../src/bible.ts";
import { styleBibleOf } from "../../src/bible-view.ts";
import { styleNotes, styleText } from "../../src/request.ts";
import { pieceLine } from "../../src/sheet/pieces.ts";
import { protectedFields } from "../../src/policy/brief.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("a description or name-only lock keeps unrelated defaults and look precedence", async () => {
  const world = await syntheticWorld();
  const doc = await loadBible(await syntheticBibleMd(world));
  const b = doc.data;
  b.subjects = { fern: { description: "a baker in a red scarf" } };
  b.identities["moss"] = {
    version: "1",
    approved: true,
    turnaround: "refs/fern-turnaround.png",
    signatureFeatures: ["moss"],
    palette: ["#000000"],
  };
  b.looks = { tiny: { proportions: "three heads tall" } };
  for (const axis of [
    "stocky build, short legs, oversized hands",
    "every figure has short limbs, four fingers",
    "six heads tall, strong thighs",
  ]) {
    b.axes.proportions = axis;
    const bible = styleBibleOf(doc);
    for (const assetId of ["fern", "moss"]) {
      assert.equal(protectedFields(b, [], assetId).proportions, axis);
      const notes = styleNotes({ assetId, kind: "still", look: "tiny" }, bible).join("\n");
      assert.ok(notes.includes(axis + " (unless the asset's look sets it)"));
      assert.ok(notes.includes("three heads tall"));
    }
  }
});

test("piece sheets scope defaults per subject in either order", async () => {
  const world = await syntheticWorld();
  const axis = "large shoulder pads, six heads tall";
  const bible = styleBibleOf(
    await loadBible(
      await syntheticBibleMd(world, (b) => {
        b.axes.proportions = axis;
        b.subjects = {
          fern: { kind: "character", description: "a loose shirt with short sleeves" },
        };
      }),
    ),
  );
  const fern = { assetId: "fern", kind: "still", subject: "fern" } as const;
  const moss = { ...fern, subject: "moss", assetId: "moss", fields: { kind: "character" } };
  for (const first of [fern, moss])
    assert.ok(!styleText(first, bible, [], "pieces").includes("shoulder pads"));
  assert.ok(pieceLine(moss, bible).includes(axis));
  assert.ok(!pieceLine(fern, bible).includes("shoulder pads"));
  assert.ok(pieceLine(fern, bible).includes("six heads tall"));
});
