import "../fixtures/env.ts";
import { parseIndex } from "../../src/library/folder.ts";
import assert from "node:assert/strict";
import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureLibrary, libraryProfile } from "../fixtures/library.ts";
import { readLibrary, rebuildLibrary } from "../../src/library/maintain.ts";

test("rebuild preserves neighbouring rows when a card cannot be read", async (t) => {
  const { dir, root } = fixtureLibrary();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const index = join(root, "index.md");
  const lantern = async () =>
    parseIndex(await readFile(index, "utf8"), index).assets.filter((a) => a.id === "lantern");
  const original = await lantern();
  assert.equal(original.length, 1);
  const card = join(root, "lantern.md");
  const text = await readFile(card, "utf8");
  await writeFile(card, "<<<<<<< ours\n" + text + "=======\n>>>>>>> theirs\n");
  const state = await readLibrary(libraryProfile(), dir);
  assert.ok(state.problems.some((p) => p.code === "card_invalid"));
  await rebuildLibrary(state);
  assert.deepEqual(await lantern(), original);
});
