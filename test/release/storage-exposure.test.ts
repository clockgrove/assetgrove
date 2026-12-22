import { writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { sha, target } from "../fixtures/storage-target.ts";

test("private exposure is reported only when an unsigned request succeeds", async (t) => {
  const library = await target("no");
  await library.handOff();
  const hash = sha(await readFile(join(library.root, "assets", "fern-idle.png")));
  const key = "/bucket/private/sha256/" + hash;
  let exposed = true;
  const anonymous: string[] = [];
  const server = createServer((request, response) => {
    if (request.method !== "HEAD" || request.url !== key) return response.writeHead(404).end();
    const signed = !!request.headers.authorization;
    if (!signed && !request.headers["x-amz-security-token"]) anonymous.push(request.url);
    response.writeHead(signed || exposed ? 200 : 403).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const uri = `s3://bucket/private?endpoint=http://127.0.0.1:${address.port}&forcePathStyle=true`;
  const env = { id: "EXPOSURE_ID", secret: "EXPOSURE_SECRET" };
  for (const name of Object.values(env)) process.env[name] = "synthetic";
  t.after(() => {
    for (const name of Object.values(env)) delete process.env[name];
  });
  writeSettings({
    storage: { store: { use: "media" }, stores: { media: { uri, auth: { kind: "keys", env } } } },
  });
  for (exposed of [true, false]) {
    const { findings } = await library.run(["doctor", "--remote"]);
    const codes = (findings as { code: string }[]).map((f) => f.code);
    assert.deepEqual(anonymous.splice(0), [key]);
    assert.equal(codes.includes("storage-exposure:media"), exposed);
  }
});
