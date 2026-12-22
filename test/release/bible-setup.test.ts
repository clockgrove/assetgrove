import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { loadBible } from "../../src/bible.ts";
import { styleBibleOf } from "../../src/bible-view.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";
import { withYes } from "../fixtures/yes.ts";

test("a first subject and perspective each show their change and wait for confirmation", async () => {
  const world = await syntheticWorld();
  const bible = await syntheticBibleMd(world, (data) => {
    delete data.subjects;
    delete data.perspective;
    data.anchors.positive = [];
  });
  const run = (...args: string[]) => cli(["bible", ...args, "--bible", bible, "--json"]);
  async function edit(args: string[], path: string, after: string) {
    const before = await readFile(bible, "utf8");
    const preview = await run(...args, "--preview");
    assert.equal(preview.code, 0, preview.stdout);
    const shown = JSON.parse(preview.stdout);
    assert.deepEqual(shown.changes, [{ path, before: null, after }]);
    assert.ok(shown.diff.length);
    assert.equal((await run(...args)).code, 8);
    assert.equal(await readFile(bible, "utf8"), before);
    const result = await withYes(() => run(...args));
    assert.equal(result.code, 0, result.stdout);
    assert.deepEqual(JSON.parse(result.stdout).changes, shown.changes);
  }
  const subject = ["--subject", "sage"];
  const add = ["add-subject", ...subject, "--description", "green fox"];
  await edit(add, "subjects.sage.description", "green fox");
  assert.equal((await run(...add)).code, 2);
  const image = join(world.dir, "key-pose.png");
  const anchor = await withYes(() =>
    run("anchor", "add", ...subject, "--role", "positive", "--image", image),
  );
  assert.equal(anchor.code, 0, anchor.stdout);
  const path = JSON.parse(anchor.stdout).anchor.path;
  assert.equal((await run("perspective", "--path", "absent.png")).code, 2);
  await edit(["perspective", "--path", path], "perspective", path);
  assert.equal((await run("anchor", "remove", "--path", path, "--preview")).code, 2);
  const { data } = await loadBible(bible);
  assert.equal(data.subjects?.["sage"]?.description, "green fox");
  assert.equal(data.perspective, path);
});

test("confirmed removal refuses an alias of the perspective anchor", async () => {
  const edit = (b: object) => Object.assign(b, { perspective: "./refs/perspective.png" });
  const bible = await syntheticBibleMd(await syntheticWorld(), edit);
  const doc = await loadBible(bible);
  const args = ["bible", "anchor", "remove", "--bible", bible, "--path", "refs/perspective.png"];
  assert.equal((await withYes(() => cli(args))).code, 2);
  assert.equal(styleBibleOf(doc).perspectiveAnchors?.[0]?.path, "refs/perspective.png");
});
