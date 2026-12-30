import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { VercelGateway } from "../../src/gateway/vercel.ts";
import { TripoProvider } from "../../src/gateway/tripo.ts";
import { StabilityProvider } from "../../src/gateway/stability.ts";

test("providers with attached keys omit Authorization on balance requests", async () => {
  const headers: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    headers.push(req.headers.authorization);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({ balance: "4", total_used: "0", code: 0, data: { balance: 7 }, credits: 7 }),
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const options = { apiKey: "synthetic-held", keyAttached: true };
    const gateway = new VercelGateway({ ...options, baseURL: baseUrl + "/v4/ai" });
    assert.equal((await gateway.credits()).balanceUsd, 4);
    const tripo = new TripoProvider({ ...options, baseUrl });
    assert.equal((await tripo.limitReading()).balance, 7);
    const stability = new StabilityProvider({ ...options, baseUrl });
    assert.equal((await stability.limitReading()).balance, 7);
    assert.deepEqual(headers, [undefined, undefined, undefined]);
  } finally {
    server.close();
  }
});
