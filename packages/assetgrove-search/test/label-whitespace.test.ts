import assert from "node:assert/strict";
import { test } from "node:test";
import { renameWhere } from "../src/documents.ts";
import { parseVocabulary, labelFilters } from "../../../src/library/labels.ts";
const vocabulary = {
  format: "assetgrove-labels/1",
  labels: [{ name: "object", aliases: ["props"] }],
};
test("label filter whitespace resolves through the adapter's where renames", () => {
  const parsed = parseVocabulary(JSON.stringify(vocabulary), "labels");
  for (const filter of ["tag=props", "tag = props", "label = props", "  label\t= props  "]) {
    assert.deepEqual(renameWhere(labelFilters([filter], parsed)), ["tags=object"]);
  }
});
