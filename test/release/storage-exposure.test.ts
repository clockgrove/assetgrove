import { writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { doctorCommand } from "../../src/commands/doctor.ts";
import { loadSettings } from "../../src/settings.ts";
import { sha, target } from "../fixtures/storage-target.ts";

async function exposureServer(t: TestContext, allowSigned: boolean) {
  const library = await target("no");
  await library.handOff();
  const hash = sha(await readFile(join(library.root, "assets", "fern-idle.png")));
  const key = "/bucket/private/sha256/" + hash;
  let exposed = true;
  const anonymous: string[] = [];
  const server = createServer((request, response) => {
    const signed = !!request.headers.authorization;
    if (signed && !allowSigned) return response.writeHead(403).end();
    if (request.method !== "HEAD" || request.url !== key) return response.writeHead(404).end();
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
  const check = async (allowUnsigned: boolean) => {
    exposed = allowUnsigned;
    const {
      fields: { findings },
    } = await doctorCommand.run(
      { target: library.root, remote: true },
      { settings: loadSettings(), log: () => {} },
    );

    const codes = (findings as { code: string }[]).map((f) => f.code);
    assert.deepEqual(anonymous.splice(0), [key]);
    return codes;
  };
  return check;
}

test("private exposure is reported only when an unsigned request succeeds", async (t) => {
  const check = await exposureServer(t, true);
  assert.equal((await check(true)).includes("storage-exposure:media"), true);
  assert.equal((await check(false)).includes("storage-exposure:media"), false);
});

test("signed denial does not hide public access to a private object", async (t) => {
  const check = await exposureServer(t, false);
  const codes = await check(true);
  assert.ok(codes.includes("storage-denied"));
  assert.ok(codes.includes("storage-exposure:media"));
});

test("HTTPS exposure uses the anonymous result after a redirect", async (t) => {
  const library = await target("no");
  await library.handOff();
  const hash = sha(await readFile(join(library.root, "assets", "fern-idle.png")));
  const key = "/private/sha256/" + hash;
  const requests: string[] = [];
  const server = createServer((request, response) => {
    if (request.method !== "HEAD" || request.headers.authorization || !request.url)
      return response.writeHead(403).end();
    if (request.url !== key && request.url !== "/object") return response.writeHead(404).end();
    requests.push(request.url);
    if (request.url === key) return response.writeHead(302, { location: "/object" }).end();
    response.writeHead(200).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  // Route the adapter to loopback HTTP, keeping fetch's real redirect handling.
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input: string | URL, init: RequestInit) =>
    send(`http://127.0.0.1:${address.port}${new URL(input).pathname}`, init),
  );
  const uri = "https://media.invalid/private";
  writeSettings({
    storage: { store: { use: "media" }, stores: { media: { uri, auth: { kind: "none" } } } },
  });
  const { findings } = await library.run(["doctor", "--remote"]);
  const codes = (findings as { code: string }[]).map((f) => f.code);
  assert.ok(codes.includes("storage-exposure:media"));
  assert.deepEqual(requests, [key, "/object"]);
});
