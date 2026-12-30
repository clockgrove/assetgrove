/**
 * The pack's `http`: a `fetch` that refuses any host outside the adapter's declared hosts
 * and its settings endpoint, re-checking every redirect hop, so a provider-steered URL cannot send
 * a request anywhere else. The test serves two loopback hosts that differ by port.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { createExtensionContext } from "../../src/extension/context.ts";
import { guardedFetch, HostRefusedError } from "../../src/extension/http.ts";

const hits: string[] = [];

let declared = "";

let undeclared = "";

const listen = (handler: Parameters<typeof createServer>[1]) =>
  new Promise<ReturnType<typeof createServer>>((resolve) => {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });

let servers: ReturnType<typeof createServer>[] = [];

before(async () => {
  const other = await listen((req, res) => {
    hits.push(`other ${req.url}`);
    res.end("other");
  });
  undeclared = `127.0.0.1:${(other.address() as AddressInfo).port}`;
  const main = await listen((req, res) => {
    hits.push(`main ${req.method} ${req.url}`);
    if (req.url === "/away") {
      res.writeHead(302, { location: `http://${undeclared}/stolen` }).end();
    } else if (req.url === "/hop") {
      res.writeHead(307, { location: "/done" }).end();
    } else if (req.url === "/see-other") {
      res.writeHead(303, { location: "/done" }).end();
    } else {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => res.end(`ok ${req.method} ${body}`));
    }
  });
  declared = `127.0.0.1:${(main.address() as AddressInfo).port}`;
  servers = [other, main];
});

after(() => {
  for (const s of servers) s.close();
});

const adapter = (hosts: string[]) => ({
  id: "pack:demo",
  fixedHosts: hosts,
  endpointFromSettings: false,
});

test("http refuses an undeclared host before sending anything", async () => {
  const http = createExtensionContext("pack-demo").http(adapter([declared]));
  hits.length = 0;
  await assert.rejects(http(`http://${undeclared}/direct`), (error: unknown) => {
    assert.ok(error instanceof HostRefusedError);
    assert.equal(error.providerCode, "host_refused");
    return true;
  });
  await assert.rejects(http("file:///etc/passwd"), HostRefusedError);
  assert.deepEqual(hits, []);
});

test("http refuses a redirect to an undeclared host, and the hop is never requested", async () => {
  const http = createExtensionContext("pack-demo").http(adapter([declared]));
  hits.length = 0;
  await assert.rejects(http(`http://${declared}/away`), (error: unknown) => {
    assert.ok(error instanceof HostRefusedError);
    return true;
  });
  assert.deepEqual(hits, ["main GET /away"]);
});

test("a redirect drops the body's headers with the body, and credentials when the origin changes", async () => {
  const sent: Array<{ url: string; method: string; headers: Headers }> = [];
  const redirects: Record<string, [number, string]> = {
    "https://api.example.test/see-other": [303, "/done"],
    "https://api.example.test/move": [307, "https://files.example.test/blob"],
    "https://api.example.test/same": [307, "/done"],
  };
  const f = guardedFetch({
    adapter: "pack:demo",
    hosts: ["api.example.test", "files.example.test"],
    base: () =>
      (async (url: URL, init: RequestInit) => {
        sent.push({
          url: String(url),
          method: init.method ?? "GET",
          headers: new Headers(init.headers),
        });
        const to = redirects[String(url)];
        return to === undefined
          ? new Response("fine")
          : new Response(null, { status: to[0], headers: { location: to[1] } });
      }) as unknown as typeof fetch,
  });
  const credentials = {
    authorization: "Bearer k",
    "proxy-authorization": "Basic p",
    cookie: "c=1",
  };
  await f("https://api.example.test/see-other", {
    method: "POST",
    body: "x",
    headers: { "content-type": "text/plain", "content-language": "en", ...credentials },
  });
  const after303 = sent[1]!;
  assert.equal(after303.method, "GET");
  assert.equal(after303.headers.get("content-type"), null);
  assert.equal(after303.headers.get("content-language"), null);
  assert.equal(after303.headers.get("authorization"), "Bearer k", "same origin keeps credentials");

  for (const [path, kept] of [
    ["move", false],
    ["same", true],
  ] as const) {
    sent.length = 0;
    await f(`https://api.example.test/${path}`, { headers: credentials });
    for (const name of Object.keys(credentials))
      assert.equal(sent[1]!.headers.has(name), kept, `${path}: ${name}`);
  }
});
