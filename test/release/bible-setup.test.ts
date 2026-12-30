import "../fixtures/env.ts";
import { BibleFieldError, planBibleEdit } from "../../src/bible-edit.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("removal refuses an alias of the perspective anchor", async () => {
  const edit = (b: object) => Object.assign(b, { perspective: "./refs/perspective.png" });
  const bible = await syntheticBibleMd(await syntheticWorld(), edit);
  await assert.rejects(
    planBibleEdit(bible, {
      action: "anchor-remove",
      path: "refs/perspective.png",
      cwd: process.cwd(),
    }),
    BibleFieldError,
  );
});
