/**
 * The gateway endpoint a bench script gives the product's own settings. Settings take an `http`
 * `baseURL` only on a loopback host, and Pendulum's relay (`PENDULUM_GATEWAY_URL`) is plain `http`
 * on another host, so a bench that runs a command as shipped through the relay gets a loopback
 * forwarder to it, in its own process, closed when the bench ends. `AI_GATEWAY_BASE_URL`, when
 * set, is used as given; with neither, the SDK's own endpoint (no `baseURL`).
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** Response headers fetch has already applied to the body it returns. */
const SPENT = new Set(["content-encoding", "content-length", "transfer-encoding", "connection"]);

export async function benchGatewayURL(): Promise<{ baseURL?: string; close(): Promise<void> }> {
  const set = process.env["AI_GATEWAY_BASE_URL"];
  const relay = process.env["PENDULUM_GATEWAY_URL"];
  if (set || !relay) return { ...(set && { baseURL: set }), close: async () => {} };
  const target = relay.replace(/\/$/, "");
  if (target.startsWith("https:")) return { baseURL: `${target}/v4/ai`, close: async () => {} };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", async () => {
      try {
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers))
          if (v !== undefined && k !== "host" && k !== "connection" && k !== "content-length")
            headers.set(k, Array.isArray(v) ? v.join(", ") : v);
        const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
        const answer = await fetch(`${target}${req.url ?? ""}`, {
          method: req.method ?? "GET",
          headers,
          ...(body !== undefined && req.method !== "GET" && { body }),
        });
        const out: Record<string, string> = {};
        answer.headers.forEach((v, k) => {
          if (!SPENT.has(k)) out[k] = v;
        });
        res.writeHead(answer.status, out);
        res.end(Buffer.from(await answer.arrayBuffer()));
      } catch (error) {
        res.writeHead(502, { "content-type": "text/plain" });
        res.end(`bench relay: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    baseURL: `http://127.0.0.1:${port}/v4/ai`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}
