import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { describeBible, loadBible } from "../../src/bible.ts";
import { styleBibleOf } from "../../src/bible-view.ts";
import { readSourceImage } from "../../src/image/region.ts";
import { paletteSwatch } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { gitTarget } from "../fixtures/git.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

// biome-ignore lint/suspicious/noExplicitAny: a parsed result document
const doc = (stdout: string): any => JSON.parse(stdout);

async function world() {
  const w = await syntheticWorld();
  const bible = await syntheticBibleMd(w, (b) => {
    b.looks = { night: { lightingKey: "moonlight" } };
  });
  return { w, bible, image: join(w.dir, "key-pose.png") };
}

test("bible swatch writes the swatch stage sends, byte for byte, through the CLI and the bible tool", async () => {
  const { w, bible } = await world();
  const sent = paletteSwatch(styleBibleOf(await loadBible(bible)).palette).bytes;
  const out = join(w.dir, "out", "swatch.png");
  const r = await cli(["bible", "swatch", "--bible", bible, "--out", out, "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(new Uint8Array(await readFile(out)), sent);
  assert.equal(doc(r.stdout).out, out);
  const client = new Client({ name: "test", version: "1" });
  await connectMcp(client);
  const viaMcp = join(w.dir, "mcp.png");
  const result = await client.callTool({
    name: "bible",
    arguments: { action: "swatch", bible, out: viaMcp },
  });
  assert.equal((result.structuredContent as { ok: boolean }).ok, true);
  assert.deepEqual(new Uint8Array(await readFile(viaMcp)), sent);
  await client.close();
});

test("bible anchor add copies a region and lists it, again changes nothing, remove keeps the file", async () => {
  const { w, bible, image } = await world();
  const before = await loadBible(bible);
  const args = ["bible", "anchor", "add", "--bible", bible, "--image", `${image}#xywh=0,0,16,8`];
  const fields = ["--role", "positive", "--subject", "fern", "--look", "night", "--view", "front"];
  const r = await cli([...args, ...fields, "--license", "CC-BY-4.0", "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const added = doc(r.stdout);
  assert.equal(added.lookChanged, true);
  assert.equal(added.version, before.data.version);
  assert.ok(added.notice.includes("version"));
  const after = await describeBible(bible);
  assert.equal(after.version, before.data.version);
  const entry = after.anchors.positive.at(-1)!;
  assert.deepEqual(entry, {
    path: added.anchor.path,
    role: "positive",
    subject: "fern",
    look: "night",
    view: "front",
    license: "CC-BY-4.0",
  });
  const cropped = await readSourceImage(`${image}#xywh=0,0,16,8`, "--image");
  assert.deepEqual(new Uint8Array(await readFile(join(w.bibleDir, entry.path))), cropped.bytes);

  const text = await readFile(bible, "utf8");
  const again = await cli([...args, ...fields, "--license", "CC-BY-4.0", "--json"]);
  assert.equal(again.code, 0, again.stdout);
  assert.equal(doc(again.stdout).changed, false);
  assert.equal(await readFile(bible, "utf8"), text);

  const removed = await cli([
    "bible",
    "anchor",
    "remove",
    "--bible",
    bible,
    "--path",
    entry.path,
    "--json",
  ]);
  assert.equal(removed.code, 0, removed.stdout);
  assert.equal(doc(removed.stdout).lookChanged, true);
  const final = await describeBible(bible);
  assert.deepEqual(final.anchors, before.data.anchors);
  assert.equal(final.version, before.data.version);
  assert.ok(existsSync(join(w.bibleDir, entry.path)));
});

test("bible anchor add refuses each bad field with invalid_input naming it and writes nothing", async () => {
  const { w, bible, image } = await world();
  const text = await readFile(bible, "utf8");
  const cases: [string, string[]][] = [
    ["image", ["--image", join(w.dir, "missing.png")]],
    ["image", ["--image", bible]],
    ["view", ["--view", "top"]],
    ["subject", ["--subject", "nobody"]],
    ["look", ["--look", "day"]],
    ["license", ["--license", "Bogus-1.0"]],
    ["license", ["--license", "MIT OR Apache-2.0"]],
  ];
  for (const [field, extra] of cases) {
    const r = await cli([
      ...["bible", "anchor", "add", "--bible", bible, "--image", image, "--role", "negative"],
      ...extra,
      "--json",
    ]);
    assert.equal(r.code, 2, `${field} ${extra.join(" ")}: ${r.stdout}`);
    const out = doc(r.stdout);
    assert.equal(out.error.code, "invalid_input");
    assert.equal(out.field, field, extra.join(" "));
    assert.equal(await readFile(bible, "utf8"), text);
    assert.equal(existsSync(join(w.bibleDir, "anchors")), false);
  }
});

test("the bible tool's anchor-add and anchor-remove actions edit the anchors", async () => {
  const { w, bible, image } = await world();
  const client = new Client({ name: "test", version: "1" });
  await connectMcp(client);
  const add = await client.callTool({
    name: "bible",
    arguments: { action: "anchor-add", bible, image, role: "negative", license: "LicenseRef-mine" },
  });
  const added = add.structuredContent as { ok: boolean; anchor: { path: string } };
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal((await describeBible(bible)).anchors.negative.at(-1)!.path, added.anchor.path);
  const remove = await client.callTool({
    name: "bible",
    arguments: { action: "anchor-remove", bible, path: join(w.bibleDir, added.anchor.path) },
  });
  assert.equal((remove.structuredContent as { ok: boolean }).ok, true);
  assert.deepEqual((await describeBible(bible)).anchors.negative, []);
  await client.close();
});

test("bible anchor add again changes nothing when the first add set the bible's referenceLicense", async () => {
  const w = await syntheticWorld();
  const dir = gitTarget(join(w.dir, "fresh"));
  const init = await cli(["init", "--directory", dir, "--world", "Fresh", "--json"]);
  assert.equal(init.code, 0, init.stdout + init.stderr);
  const bible = (doc(init.stdout).files as { path: string; role: string }[]).find(
    (f) => f.role === "bible",
  )!.path;
  await writeFile(bible, (await readFile(bible, "utf8")).replace(/^referenceLicense:.*\n/m, ""));
  assert.equal((await loadBible(bible)).data.referenceLicense, undefined);
  const args = ["bible", "anchor", "add", "--bible", bible, "--image", join(w.dir, "key-pose.png")];
  const fields = ["--role", "positive", "--license", "CC-BY-4.0", "--json"];
  const first = await cli([...args, ...fields]);
  assert.equal(first.code, 0, first.stdout + first.stderr);
  assert.equal(doc(first.stdout).referenceLicense, "CC-BY-4.0");
  const text = await readFile(bible, "utf8");
  const again = await cli([...args, ...fields]);
  assert.equal(again.code, 0, again.stdout);
  assert.equal(doc(again.stdout).changed, false);
  assert.equal(doc(again.stdout).lookChanged, false);
  assert.equal(await readFile(bible, "utf8"), text);
});

test("bible anchor remove finds the anchor by real path when --bible goes through a symlink", async () => {
  const { w, image } = await world();
  const link = join(w.dir, "linked-bible");
  await symlink(w.bibleDir, link);
  const bible = join(link, "BIBLE.md");
  const add = await cli([
    "bible",
    "anchor",
    "add",
    "--bible",
    bible,
    "--image",
    image,
    "--role",
    "negative",
    "--json",
  ]);
  assert.equal(add.code, 0, add.stdout + add.stderr);
  const path = doc(add.stdout).anchor.path;
  const removed = await cli([
    ...["bible", "anchor", "remove", "--bible", bible],
    ...["--path", join(w.bibleDir, path), "--json"],
  ]);
  assert.equal(removed.code, 0, removed.stdout + removed.stderr);
  assert.deepEqual((await describeBible(bible)).anchors.negative, []);
});
