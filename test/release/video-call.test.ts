/**
 * The `video` call kind (#821): one image-to-video call reserves the route's estimate and records
 * the first frame's hash; a budget under the estimate refuses before the provider is called.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { Budget, BudgetExceededError } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ProviderError } from "../../src/errors.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { VercelGateway } from "../../src/gateway/vercel.ts";
import { defaultRoutes, VIDEO_OPERATION } from "../../src/routes.ts";
import type { Routes } from "../../src/routes.ts";
import type { LoadedReference } from "../../src/types.ts";

const ESTIMATE = 0.35;
const bytes = new Uint8Array([1, 2, 3, 4]);
const first: LoadedReference = {
  role: "first-frame",
  path: "frames/0.png",
  mediaType: "image/png",
  bytes,
  sha256: createHash("sha256").update(bytes).digest("hex"),
};

function caller(budgetUsd: number) {
  const provider = new ScriptedProvider({
    image: () => ({ images: [] }),
    vision: () => ({ text: "" }),
    video: () => ({ video: { mediaType: "video/mp4", bytes: new Uint8Array([9, 9]) } }),
  });
  const routes = { [VIDEO_OPERATION]: defaultRoutes[VIDEO_OPERATION] } as unknown as Routes;
  const budget = new Budget(budgetUsd);
  return { provider, budget, caller: new Caller({ provider, budget, routes }) };
}

test("a video call reserves the route's estimate and records its first frame", async () => {
  const { provider, budget, caller: c } = caller(1);
  const video = await c.video(VIDEO_OPERATION, "a walk cycle", { first }, { durationS: 5 });
  assert.equal(video.mediaType, "video/mp4");
  assert.equal(budget.spentUsd, ESTIMATE);
  const record = c.records[0]!;
  assert.equal(record.operation, VIDEO_OPERATION);
  assert.equal(record.model, "klingai/kling-v2.6-i2v");
  assert.deepEqual(record.parameters["frames"], {
    first: { role: "first-frame", path: "frames/0.png", sha256: first.sha256 },
  });
  assert.deepEqual(
    provider.calls.map((call) => call.kind),
    ["video"],
  );
});

test("a budget below the video estimate refuses before the provider is called", async () => {
  const { provider, caller: c } = caller(0.34);
  await assert.rejects(c.video(VIDEO_OPERATION, "a walk cycle", { first }), BudgetExceededError);
  assert.equal(provider.calls.length, 0);
});

test("the gateway serves video as a job that another process collects without starting it again", async () => {
  const starts: Record<string, unknown>[] = [];
  let reads = 0;
  const clip = Buffer.from([0, 0, 0, 24, 102, 116, 121, 112]);
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      res.setHeader("content-type", "application/json");
      if (req.url?.endsWith("/video-model/start")) {
        starts.push(body);
        res.end(JSON.stringify({ operation: { id: "op-1" } }));
        return;
      }
      assert.deepEqual(body["operation"], { id: "op-1" });
      reads++;
      res.end(
        JSON.stringify(
          reads === 1
            ? { status: "pending" }
            : {
                status: "completed",
                videos: [{ type: "base64", data: clip.toString("base64"), mediaType: "video/mp4" }],
                providerMetadata: { gateway: { cost: 0.21, generationId: "gen_video1" } },
              },
        ),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const gateway = () =>
    new VercelGateway({ apiKey: "test-key", baseURL: `http://127.0.0.1:${port}/v4/ai` });
  const route = defaultRoutes[VIDEO_OPERATION]!;
  const request = {
    model: route.model,
    prompt: "a walk cycle",
    firstFrame: { mediaType: "image/png", bytes },
    durationS: 5,
    ...(route.providerOptions !== undefined && { providerOptions: route.providerOptions }),
  };
  try {
    const handle = await gateway().jobs.video!.submit(request, { key: "run/video/1" });
    // A resumed run is another process: it holds only the journaled handle.
    const resumed = gateway().jobs.video!;
    assert.equal(await resumed.status(handle), "running");
    assert.equal(await resumed.status(handle), "done");
    const result = await resumed.result(handle, request);
    assert.deepEqual([...result.video.bytes], [...clip]);
    assert.equal(result.video.mediaType, "video/mp4");
    assert.equal(result.costUsd, 0.21);
    assert.equal(result.requestId, "gen_video1");
    assert.equal(starts.length, 1);
    // The request the $0.35 estimate prices: no audio, the pro mode, 5 s.
    assert.equal(starts[0]!["generateAudio"], false);
    assert.deepEqual(starts[0]!["providerOptions"], { klingai: { mode: "pro" } });
    assert.equal(starts[0]!["duration"], 5);
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test("a clip served by URL that fails to download is a provider error naming its host", async () => {
  // A port nothing listens on: the download is refused before any status.
  const closed = createServer();
  await new Promise<void>((done) => closed.listen(0, "127.0.0.1", done));
  const deadPort = (closed.address() as AddressInfo).port;
  await new Promise((done) => closed.close(done));
  let clipUrl = "";
  const server = createServer((req, res) => {
    if (req.url === "/missing.mp4") {
      res.statusCode = 404;
      res.end();
      return;
    }
    req.resume();
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          status: "completed",
          videos: [{ type: "url", url: clipUrl, mediaType: "video/mp4" }],
          providerMetadata: { gateway: {} },
        }),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const jobs = new VercelGateway({ apiKey: "test-key", baseURL: `http://127.0.0.1:${port}/v4/ai` })
    .jobs.video!;
  const route = defaultRoutes[VIDEO_OPERATION]!;
  const request = {
    model: route.model,
    prompt: "a walk cycle",
    firstFrame: { mediaType: "image/png", bytes },
  };
  const handle = JSON.stringify({ model: route.model, operation: { id: "op-1" } });
  try {
    clipUrl = `http://127.0.0.1:${deadPort}/clip.mp4`;
    await assert.rejects(jobs.result(handle, request), (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.match(
        error.message,
        new RegExp(`clip download from 127\\.0\\.0\\.1:${deadPort} failed`),
      );
      assert.ok(error.cause !== undefined, "the fetch failure is kept as the cause");
      return true;
    });
    clipUrl = `http://127.0.0.1:${port}/missing.mp4`;
    await assert.rejects(jobs.result(handle, request), (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.match(
        error.message,
        new RegExp(`clip download from 127\\.0\\.0\\.1:${port} answered 404`),
      );
      return true;
    });
  } finally {
    await new Promise((done) => server.close(done));
  }
});
