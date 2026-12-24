import assert from "node:assert/strict";
import { test } from "node:test";
import { brokenDesignLinks, decisionPages } from "../fixtures/design.ts";

test("every design link resolves, and no heading carries a date or issue number", () => {
  const dated = decisionPages().flatMap(({ headings }) =>
    headings.map((h) => h.title).filter((t) => /\d{4}-\d{2}-\d{2}|#\d+/.test(t)),
  );
  assert.deepEqual({ broken: brokenDesignLinks(), dated }, { broken: [], dated: [] });
});
