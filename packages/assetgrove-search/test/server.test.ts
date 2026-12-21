/** The shared store as a GroveIndex server: the slot over HTTP, the server or this machine embedding. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { LocalIndex, ScriptedEmbedder, startServer } from "@clockgrove/groveindex";
import { FIELDS } from "../src/documents.ts";
import { SearchError } from "../src/errors.ts";
import { searchSlot } from "../src/extension.ts";
import { cleanup, tempDir } from "./helpers/fixture.ts";
import { makeProject, routePort } from "./helpers/project.ts";
import { RouteEmbedder } from "../src/route-embedder.ts";

/**
 * The variable search.store.credentialsEnv.serverKey names here. GroveIndex's remote backend reads it from
 * process.env, so the test sets it there; it is one of the names test/env-names.test.ts allows, and the test
 * puts back what it held.
 */
const KEY_VARIABLE = "TRIPO_API_KEY";
const KEY = "a-key-for-the-test-server";
const collection = createHash("sha256").update("game:demo\0origin:root-1").digest("hex");

for (const embeds of ["here", "server"] as const) {
  test(`search index, find, a near match and status run over a GroveIndex server that embeds ${embeds === "here" ? "nothing: this machine sends vectors" : "the media it receives"}`, async () => {
    const p = await makeProject();
    const dir = await tempDir("server");
    const served = await LocalIndex.open({
      dir,
      collection,
      embedder: new ScriptedEmbedder(),
      fields: FIELDS,
    });
    const servedB = await LocalIndex.open({
      dir,
      collection: createHash("sha256").update("game:other\0origin:root-1").digest("hex"),
      embedder: new ScriptedEmbedder(),
      fields: FIELDS,
    });
    const server = await startServer({
      indexes: [served, servedB],
      key: KEY,
      port: 0,
      host: "127.0.0.1",
    });
    const held = process.env.TRIPO_API_KEY;
    process.env.TRIPO_API_KEY = KEY;
    try {
      const ctx = p.context({
        store: {
          uri: server.url,
          options: {},
          credentialsEnv: { serverKey: KEY_VARIABLE },
          embeds,
          writer: true,
        },
      });
      ctx.env = { [KEY_VARIABLE]: KEY };

      const indexed = (await searchSlot.index({}, ctx)) as {
        remote: { written: boolean; stats: { written: number }; builtFrom: { head: string } };
      };
      assert.equal(indexed.remote.written, true);
      assert.ok(indexed.remote.stats.written > 0);
      assert.equal(indexed.remote.builtFrom.head, "head-1");

      const found = await searchSlot.find({ words: "lantern lamp", limit: 5 }, ctx);
      const sources = new Map(found.hits.map((h) => [h.address, h.source]));
      assert.equal(sources.get("asset://g/pick/lantern"), "pick");
      assert.equal(sources.get("asset://g/candidate/lamp"), "candidate");
      assert.equal(found.fresh, true);
      assert.equal(found.builtFrom?.head, "head-1");
      const like = await searchSlot.find(
        { like: { address: "asset://g/pick/bridge" }, limit: 2 },
        ctx,
      );
      assert.equal(like.hits[0]?.address, "asset://g/pick/bridge");
      // A work tree whose local index is not built yet finds by the address of a candidate it holds.
      const fresh = await makeProject();
      try {
        const freshCtx = { ...fresh.context({ store: ctx.settings.store }), env: ctx.env };
        const lamp = await searchSlot.find(
          { like: { address: "asset://g/candidate/lamp" }, limit: 1 },
          freshCtx,
        );
        assert.equal(lamp.hits[0]?.address, "asset://g/candidate/lamp");
      } finally {
        await cleanup(fresh.root, fresh.stateDir);
      }

      const near = await searchSlot.nearMatch!(
        { kind: "sprite", subject: "lantern", references: [], limit: 5 },
        ctx,
      );
      assert.equal(near.hits[0]?.address, "asset://g/pick/lantern");

      const status = (await searchSlot.status(ctx)) as {
        remote: { uri: string; writer: boolean; collection: string; fresh: boolean };
      };
      assert.equal(status.remote.uri, server.url);
      assert.equal(status.remote.writer, true);
      assert.equal(status.remote.collection, collection);
      assert.equal(status.remote.fresh, true);

      const b = await makeProject();
      try {
        await writeFile(join(b.root, "pick/zebra.png"), "striped zebra on a plain");
        await writeFile(
          join(b.root, "pick/zebra.card.json"),
          JSON.stringify({ kind: "sprite", title: "Zebra", text: "A striped zebra." }),
        );
        const ctxB = { ...b.context({ store: ctx.settings.store }), game: "other", env: ctx.env };
        await searchSlot.index({}, ctxB);
        const addresses = async (allGames?: true) =>
          (await searchSlot.find({ limit: 50, ...(allGames && { allGames }) }, ctx)).hits.map(
            (h) => h.address,
          );
        assert.ok(!(await addresses()).includes("asset://g/pick/zebra"));
        assert.ok((await addresses(true)).includes("asset://g/pick/zebra"));
      } finally {
        await cleanup(b.root, b.stateDir);
      }
    } finally {
      if (held === undefined) delete process.env.TRIPO_API_KEY;
      else process.env.TRIPO_API_KEY = held;
      await server.close();
      served.close();
      servedB.close();
      await cleanup(p.root, p.stateDir, dir);
    }
  });
}

test("a server store whose key variable is not named or not set is settings_invalid, naming the variable", async () => {
  const p = await makeProject();
  try {
    const store = (credentialsEnv: { serverKey?: string }) => ({
      uri: "http://127.0.0.1:1",
      options: {},
      credentialsEnv,
      embeds: "here" as const,
      writer: false,
    });
    const refused = (variable?: string) => (e: unknown) =>
      e instanceof SearchError &&
      e.code === "settings_invalid" &&
      (variable === undefined || e.message.includes(variable));
    await assert.rejects(
      searchSlot.find({ words: "x", limit: 1 }, p.context({ store: store({}) })),
      refused(),
    );
    const unset = p.context({ store: store({ serverKey: KEY_VARIABLE }) });
    await assert.rejects(searchSlot.find({ words: "x", limit: 1 }, unset), refused(KEY_VARIABLE));
    unset.env = { [KEY_VARIABLE]: "" };
    await assert.rejects(searchSlot.status(unset), refused(KEY_VARIABLE));
  } finally {
    await cleanup(p.root, p.stateDir);
  }
});

test("under the hosted embedder, a server this machine embeds for is never sent an image", async () => {
  const p = await makeProject();
  const dir = await tempDir("server-paid");
  const calls = { n: 0 };
  const served = await LocalIndex.open({
    dir,
    collection,
    embedder: new RouteEmbedder(routePort("model-a", calls)),
    fields: FIELDS,
  });
  // Every example the server is asked to resolve, as the server hands it to its index.
  const asked: string[] = [];
  const resolve = served.exampleVector.bind(served);
  served.exampleVector = (example, ...rest) => {
    asked.push(JSON.stringify(example));
    return resolve(example, ...rest);
  };
  const server = await startServer({ indexes: [served], key: KEY, port: 0, host: "127.0.0.1" });
  const held = process.env.TRIPO_API_KEY;
  process.env.TRIPO_API_KEY = KEY;
  try {
    const store = {
      uri: server.url,
      options: {},
      credentialsEnv: { serverKey: KEY_VARIABLE },
      embeds: "here" as const,
      writer: true,
    };
    const ctx = (withEmbed: boolean) => ({
      ...p.context({ embedder: "route", store }),
      env: { [KEY_VARIABLE]: KEY },
      embedder: routePort("model-a", calls, withEmbed),
    });
    await searchSlot.index({}, ctx(true));
    calls.n = 0;
    // The lantern is a pick: only the server holds its vector.
    const lantern = await readFile(join(p.root, "pick/lantern.png"));
    const near = await searchSlot.nearMatch!(
      { kind: "sprite", subject: "lantern", references: [lantern], limit: 5 },
      ctx(false),
    );
    assert.deepEqual(near.hits[0]?.why, { words: true, references: [] });
    await assert.rejects(
      searchSlot.find({ like: { image: lantern }, limit: 1 }, ctx(false)),
      (e: unknown) => e instanceof SearchError && e.details.reason === "not_indexed",
    );
    assert.equal(calls.n, 0);
    const image = lantern.toString("base64");
    assert.ok(!asked.some((a) => a.includes(image) || a.includes('"image"')), asked.join("\n"));
  } finally {
    if (held === undefined) delete process.env.TRIPO_API_KEY;
    else process.env.TRIPO_API_KEY = held;
    await server.close();
    served.close();
    await cleanup(p.root, p.stateDir, dir);
  }
});
