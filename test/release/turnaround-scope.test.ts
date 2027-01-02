import assert from "node:assert/strict";
import { test } from "node:test";
import { FIGURES_ONLY } from "../../src/proportions.ts";
import { turnaroundPrompt } from "../../src/turnaround.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";

test("turnarounds scope proportions for both untyped and unlisted subjects", async () => {
  const { bible } = await syntheticWorld();
  const note = "proportions: six heads tall";
  bible.notes = [note];
  for (const subject of ["den", "basket"]) {
    const prompt = turnaroundPrompt(bible, subject, 1, 1, 1);
    assert.ok(prompt.includes(`${FIGURES_ONLY} ${note}`));
  }
});
