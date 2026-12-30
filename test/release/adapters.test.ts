import "../fixtures/env.ts";
import { cleared } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ProviderError } from "../../src/errors.ts";
import type { Script } from "../../src/gateway/scripted.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createProvider } from "../../src/providers/adapter.ts";
import { defaultRoutes } from "../../src/routes.ts";

const KEY = "adapter-test-key-0123456789";

function script(paid: boolean): Script {
  return {
    ...(paid && { paid: true }),
    image: () => ({ images: [{ mediaType: "image/png", bytes: new Uint8Array([1]) }] }),
    vision: () => ({ text: "ok" }),
  };
}

interface Seen {
  method: string;
  path: string;
  auth: string | undefined;
}

/** A loopback HTTP fixture that records each request and answers with `reply`. */
async function fixture(
  reply: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ url: string; seen: Seen[]; close: () => void }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    seen.push({ method: req.method ?? "", path: req.url ?? "", auth: req.headers.authorization });
    req.resume();
    req.on("end", () => reply(req, res));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, seen, close: () => server.close() };
}

test("the gateway's resolved host is its fixed host even with ANTHROPIC_BASE_URL and OPENAI_BASE_URL set; a loopback settings baseURL is used", async () => {
  const env = {
    VERCEL_AI_GATEWAY_API_KEY: KEY,
    ANTHROPIC_BASE_URL: "http://127.0.0.1:9/anthropic",
    OPENAI_BASE_URL: "http://127.0.0.1:9/openai",
  };
  const saved = { a: process.env["ANTHROPIC_BASE_URL"], o: process.env["OPENAI_BASE_URL"] };
  process.env["ANTHROPIC_BASE_URL"] = env.ANTHROPIC_BASE_URL;
  process.env["OPENAI_BASE_URL"] = env.OPENAI_BASE_URL;
  try {
    const fixed = createProvider("vercel-ai-gateway", {}, { env });
    assert.deepEqual(fixed.provider.billing.hosts, ["ai-gateway.vercel.sh"]);
    assert.equal(fixed.provider.billing.paid, true);
    assert.equal(fixed.keyPresent, true);

    const server = await fixture((_req, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "fixture", type: "invalid_request_error" } }));
    });
    try {
      const local = createProvider(
        "relay",
        { adapter: "vercel-ai-gateway", baseURL: `${server.url}/v4/ai` },
        { env },
      );
      assert.deepEqual(local.provider.billing.hosts, [new URL(server.url).host]);
      await assert.rejects(
        local.provider.analyzeImages({ model: "openai/gpt-5", prompt: "hello", images: [] }),
        ProviderError,
      );
      assert.ok(server.seen.length > 0, "the loopback fixture received the call");
      for (const { path, auth } of server.seen) {
        assert.match(path, /^\/v4\/ai\//);
        assert.equal(auth, `Bearer ${KEY}`);
      }
    } finally {
      server.close();
    }
  } finally {
    for (const [name, value] of [
      ["ANTHROPIC_BASE_URL", saved.a],
      ["OPENAI_BASE_URL", saved.o],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("a provider error whose response body holds text never shows that body in the error message", async () => {
  const BODY = "BODY-TEXT-must-not-appear internal trace 7f3a";
  const replies: [number, string, string][] = [
    [422, "text/plain", BODY],
    [404, "text/html", `<html><body>${BODY}</body></html>`],
    [
      400,
      "application/json",
      JSON.stringify({
        error: { message: "bad request", type: "invalid_request_error", detail: BODY },
        trace: BODY,
      }),
    ],
  ];
  for (const [status, type, body] of replies) {
    const server = await fixture((_req, res) => {
      res.writeHead(status, { "content-type": type });
      res.end(body);
    });
    try {
      const { provider } = createProvider(
        "relay",
        { adapter: "vercel-ai-gateway", baseURL: `${server.url}/v4/ai` },
        { env: { VERCEL_AI_GATEWAY_API_KEY: KEY } },
      );
      await assert.rejects(
        provider.analyzeImages({ model: "openai/gpt-5", prompt: "hello", images: [] }),
        (error: Error) => {
          assert.ok(error instanceof ProviderError, error.message);
          assert.ok(!error.message.includes("BODY-TEXT"), error.message);
          assert.ok(!error.message.includes(KEY));
          assert.equal(error.cause, undefined, "nothing from the response rides along");
          return true;
        },
      );
    } finally {
      server.close();
    }
  }
});

test("an image call with a mask sends it, records it, and keys the call by it", () =>
  cleared(async () => {
    const provider = new ScriptedProvider(script(false));
    const call = new Caller({
      provider,
      providerName: "scripted",
      budget: new Budget(5),
      routes: defaultRoutes,
    });
    const mask = {
      role: "mask",
      path: "mask.png",
      mediaType: "image/png",
      bytes: new Uint8Array([9, 8]),
      sha256: "a".repeat(64),
    };
    await call.image("edit", "a fox", [], undefined, { mask });
    const sent = provider.calls[0];
    assert.ok(sent?.kind === "image");
    assert.deepEqual([...sent.request.mask!.bytes], [9, 8]);
    assert.deepEqual(call.records[0]?.parameters.mask, { path: "mask.png", sha256: mask.sha256 });
  }));
