import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { LocalIndex, ScriptedEmbedder } from "@clockgrove/groveindex";
import { FIELDS } from "../src/documents.ts";
import { SearchError } from "../src/errors.ts";
import { searchSlot } from "../src/extension.ts";
import { cleanup, snapshot, tempDir } from "./helpers/fixture.ts";
import { makeProject, type Project } from "./helpers/project.ts";

describe("a shared remote store (a local folder URI)", () => {
  let p: Project;
  let remoteDir: string;
  let uri: string;
  const tree = createHash("sha256").update("game:demo\0origin:root-1").digest("hex");
  before(async () => {
    p = await makeProject();
    remoteDir = join(await tempDir("remote"), "remote");
    uri = pathToFileURL(remoteDir).href;
  });
  after(() => cleanup(p.root, p.stateDir, remoteDir, join(remoteDir, "..")));

  const settings = (writer: boolean) => ({
    store: { uri, options: {}, credentialsEnv: {}, embeds: "here" as const, writer },
  });

  it("refuses to build from uncommitted changes and writes nothing", async () => {
    const ctx = p.context(settings(true), { head: "head-1", clean: false });
    await assert.rejects(
      searchSlot.index({}, ctx),
      (e) =>
        e instanceof SearchError &&
        e.code === "invalid_input" &&
        /uncommitted changes under the library root/.test(e.message),
    );
    await assert.rejects(snapshot(remoteDir), { code: "ENOENT" });
  });

  it("writes only pick and reference rows; candidates and folders stay local", async () => {
    const ctx = p.context(settings(true));
    const r = (await searchSlot.index({}, ctx)) as { remote: { written: boolean } };
    assert.equal(r.remote.written, true);

    const remote = await LocalIndex.open({
      dir: await tempDir("remote-read"),
      collection: tree,
      embedder: new ScriptedEmbedder(),
      fields: FIELDS,
      store: { uri },
      readOnly: true,
    });
    const rows = (await remote.find({ limit: 100 })).hits;
    assert.ok(rows.length > 0);
    assert.deepEqual(new Set(rows.map((h) => h.fields.source)), new Set(["pick", "reference"]));
    for (const h of rows) assert.notEqual(await remote.exampleVector({ id: h.id }), null);
    remote.close();

    const local = await searchSlot.find({ limit: 20 }, ctx);
    assert.deepEqual(
      new Set(local.hits.map((h) => h.source)),
      new Set(["pick", "reference", "candidate", "folder"]),
    );
  });

  it("fuses both stores in one query", async () => {
    const ctx = p.context(settings(true));
    const r = await searchSlot.find({ words: "lantern lamp", limit: 5 }, ctx);
    const got = new Map(r.hits.map((h) => [h.address, h.source]));
    assert.equal(got.get("asset://g/pick/lantern"), "pick");
    assert.equal(got.get("asset://g/candidate/lamp"), "candidate");
    assert.equal(r.fresh, true);
    assert.equal(r.builtFrom?.head, "head-1");
    const like = await searchSlot.find(
      { like: { address: "asset://g/pick/bridge" }, limit: 2 },
      ctx,
    );
    assert.equal(like.hits[0]?.address, "asset://g/pick/bridge");
  });

  it("a reader never writes the remote and reports freshness against builtFrom", async () => {
    const same = { head: "head-1", clean: true };
    const reader = p.context(settings(false), same);
    const before = await snapshot(remoteDir);
    const idx = (await searchSlot.index({}, reader)) as { remote: { written: boolean } };
    assert.equal(idx.remote.written, false);
    assert.equal((await searchSlot.find({ words: "lantern", limit: 3 }, reader)).fresh, true);

    const moved = p.context(settings(false), { head: "head-2", clean: true });
    const r = await searchSlot.find({ words: "lantern", limit: 3 }, moved);
    assert.equal(r.fresh, false);
    assert.equal(r.builtFrom?.head, "head-1");
    const st = await searchSlot.status(moved);
    assert.equal((st.remote as { fresh: boolean }).fresh, false);

    // A commit that touched nothing the shared index covers (code only) keeps it fresh.
    const codeOnly = p.context(settings(false), { head: "head-3", clean: true, changed: false });
    const fresh = await searchSlot.find({ words: "lantern", limit: 3 }, codeOnly);
    assert.equal(fresh.fresh, true);
    assert.equal(fresh.builtFrom?.head, "head-1");
    assert.equal(((await searchSlot.status(codeOnly)).remote as { fresh: boolean }).fresh, true);
    const touched = p.context(settings(false), { head: "head-3", clean: true, changed: true });
    assert.equal((await searchSlot.find({ words: "lantern", limit: 3 }, touched)).fresh, false);
    assert.equal(((await searchSlot.status(touched)).remote as { fresh: boolean }).fresh, false);
    assert.deepEqual(await snapshot(remoteDir), before);
  });

  it("names a missing credential variable, never a value", async () => {
    const ctx = p.context({
      store: {
        uri: "s3://bucket/search",
        options: { region: "r" },
        credentialsEnv: { accessKeyId: "AG_KEY", secretAccessKey: "AG_SECRET" },
        embeds: "here",
        writer: false,
      },
    });
    ctx.env = { AG_SECRET: "super-secret-value" };
    await assert.rejects(
      searchSlot.find({ words: "x", limit: 1 }, ctx),
      (e) =>
        e instanceof SearchError &&
        e.code === "settings_invalid" &&
        e.message.includes("AG_KEY") &&
        !e.message.includes("super-secret-value"),
    );
  });

  it("refuses to open a remote store with no credentials named", async () => {
    const ctx = p.context({
      store: {
        uri: "s3://bucket/search",
        options: {},
        credentialsEnv: {},
        embeds: "here",
        writer: false,
      },
    });
    await assert.rejects(
      searchSlot.find({ words: "x", limit: 1 }, ctx),
      (e) => e instanceof SearchError && e.code === "settings_invalid",
    );
  });

  it("keys shared rows by game and repository: another repository with the same game id shares nothing", async () => {
    const other = p.context(settings(true), { head: "other-1", clean: true, origin: "root-2" });
    const r = await searchSlot.find({ words: "lantern", limit: 5 }, other);
    assert.equal(r.builtFrom, null, "the other repository sees no shared build");
    assert.ok(r.hits.every((h) => h.source !== "pick" && h.source !== "reference"));
    const st = await searchSlot.status(other);
    assert.equal((st.remote as { builtFrom: unknown }).builtFrom, null);

    const shallow = p.context(settings(false), { head: "head-1", clean: true, origin: "" });
    await assert.rejects(
      searchSlot.find({ words: "lantern", limit: 1 }, shallow),
      (e) => e instanceof SearchError && /root commit/.test(e.message),
    );
  });

  it("find --game all reaches another game's picks in the shared store; without it they stay out", async () => {
    const b = await makeProject();
    try {
      await writeFile(join(b.root, "pick/zebra.png"), "striped zebra on a plain");
      await writeFile(
        join(b.root, "pick/zebra.card.json"),
        JSON.stringify({ kind: "sprite", title: "Zebra", text: "A striped zebra." }),
      );
      const ctxB = { ...b.context(settings(true)), game: "other" };
      await searchSlot.index({}, ctxB);

      const a = p.context(settings(false));
      const addresses = async (allGames?: true) =>
        (await searchSlot.find({ limit: 50, ...(allGames && { allGames }) }, a)).hits.map(
          (h) => h.address,
        );
      assert.ok(!(await addresses()).includes("asset://g/pick/zebra"));
      assert.ok((await addresses(true)).includes("asset://g/pick/zebra"));
    } finally {
      await cleanup(b.root, b.stateDir);
    }
  });
});
