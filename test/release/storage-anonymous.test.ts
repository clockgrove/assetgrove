import { writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { EXIT } from "../../src/errors.ts";
import { loadSettings } from "../../src/settings.ts";
import { openStore, StorageError } from "../../src/storage.ts";
import { fetchPublicObjects, lfsPointerText } from "../../src/storage-lfs.ts";
import { cli } from "../../src/testing/cli.ts";
import { sha, target } from "../fixtures/storage-target.ts";

async function publicRoot(t: TestContext) {
  const library = await target("yes");
  await library.handOff();
  const path = join(library.root, "assets", "fern-idle.png");
  const bytes = await readFile(path);
  const oid = sha(bytes);
  const pointer = lfsPointerText(oid, bytes.length);
  await writeFile(path, pointer);
  const requests: string[] = [];
  const reply = { status: 200, bytes };
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.headers.authorization || req.headers.cookie || req.url !== `/art/sha256/${oid}`)
      return res.writeHead(401).end();
    res.writeHead(reply.status).end(reply.bytes);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const uri = `http://127.0.0.1:${address.port}/art`;
  writeSettings({
    storage: { public: { use: "art" }, stores: { art: { uri, auth: { kind: "anonymous" } } } },
  });
  return { ...library, path, oid, bytes, pointer, requests, reply };
}

test("anonymous fetch verifies the public pointer and maps server failures before checkout", async (t) => {
  const p = await publicRoot(t);
  const fetch = () => cli(["storage", "fetch", "--target", p.root, "--json"]);
  assert.equal((await p.run(["storage", "fetch", "--dry-run"])).error, undefined);
  assert.deepEqual(p.requests, []);
  p.reply.bytes = Buffer.from("wrong");
  const { storage, stateDir } = loadSettings();
  assert.ok(storage?.public);
  const { store } = await openStore({ ...storage, store: storage.public }, stateDir, p.root);
  for (const [status, exit, code] of [
    [200, 6, "storage_checksum"],
    [404, 6, "storage_missing"],
    [403, 2, "storage_denied"],
  ] as const) {
    p.reply.status = status;
    if (status === 200) {
      const result = await fetch();
      assert.deepEqual([result.code, JSON.parse(result.stdout).error?.code], [exit, code]);
    } else {
      await assert.rejects(
        fetchPublicObjects(p.root, [{ rel: "assets/fern-idle.png", oid: p.oid }], store),
        (error: unknown) => {
          assert.ok(error instanceof StorageError);
          assert.deepEqual([EXIT[error.code], error.code], [exit, code]);
          return true;
        },
      );
    }
    assert.equal(await readFile(p.path, "utf8"), p.pointer);
  }
  p.reply.status = 200;
  p.reply.bytes = p.bytes;
  assert.equal((await fetch()).code, 0);
  assert.deepEqual(await readFile(p.path), p.bytes);
  assert.deepEqual(p.requests, Array(4).fill(`GET /art/sha256/${p.oid}`));
});

test("anonymous access allows only reads and refuses push before contacting the host", async (t) => {
  const p = await publicRoot(t);
  const who = await p.run(["storage", "whoami"]);
  assert.deepEqual(
    [who.store, who.access, who.credentialSource],
    ["art", "read", { kind: "anonymous" }],
  );
  const operations = who.operations as Record<string, { state: string }>;
  assert.deepEqual(Object.fromEntries(Object.entries(operations).map(([op, v]) => [op, v.state])), {
    get: "allowed",
    has: "allowed",
    put: "unsupported",
    list: "unsupported",
    remove: "unsupported",
    share: "unsupported",
    upload: "unsupported",
  });
  assert.equal((await p.run(["storage", "push"])).error?.code, "storage_denied");
  assert.deepEqual(p.requests, []);
});
