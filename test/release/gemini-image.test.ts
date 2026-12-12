/**
 * Image operations routed to the gateway's Gemini image models (#862): the route carries the
 * model's limits and prices, refuses what it would reject before any spend, and sends each call as
 * a language-model request that asks for an image at the route's ratio and size tier.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import type { ImageRequest } from "../../src/gateway/provider.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { VercelGateway } from "../../src/gateway/vercel.ts";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { imageForecastUsd } from "../../src/image-model.ts";
import { OutputSettingsError } from "../../src/image-output.ts";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
import { defaultRoutes, RouteUnavailableError, resolveRoute } from "../../src/routes.ts";
import type { Routes } from "../../src/routes.ts";

const providers = [{ id: "gw", adapter: gatewayAdapter }];
const NB3 = "google/gemini-nano-banana-3";
const PRO = "google/gemini-3-pro-image";
const PNG = { mediaType: "image/png", bytes: new Uint8Array([137, 80, 78, 71]) };

const resolve = (model: string, extra: Record<string, unknown> = {}) =>
  resolveRoute(
    { routes: {}, roles: { edit: { provider: "gw", model, ...extra } } } as never,
    "edit",
    providers,
  );
const refused = (e: unknown) => e instanceof RouteUnavailableError;
const refs = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ ...PNG, role: "r", path: `r${i}`, sha256: `${i}` }));
const scripted = () =>
  new ScriptedProvider({ image: () => ({ images: [PNG] }), vision: () => ({ text: "" }) });

test("a route to a Gemini image model carries Google's grant and the forecast at its size tier", () => {
  for (const model of [NB3, "google/gemini-nano-banana-2.1", PRO]) {
    const route = resolve(model, { size: "1536x1024" });
    assert.equal(route.outputGrant?.license, "LicenseRef-google-api");
    assert.ok(route.providerTerms !== undefined);
    assert.equal(route.supportsSeed, false);
    assert.equal(
      route.estimatedCostUsd,
      imageForecastUsd(route.imageModel!, { promptBytes: 8192, references: 14, imageSize: "2K" }),
    );
  }
});

test("Nano Banana 3 sends a 4,096-token cap and forecasts thinking at 8,192 (#1000)", () => {
  const model = resolve(NB3).imageModel!;
  assert.deepEqual([model.maxOutputTokens, model.forecastOutputTokens], [4096, 8192]);
  const at = (promptBytes: number, references: number, imageSize: string) =>
    imageForecastUsd(model, { promptBytes, references, imageSize });
  const tier = { "1K": 0.0336, "2K": 0.0504 };
  const forecast = (input: number, t: keyof typeof tier) =>
    (input * 1.5 + 8192 * 7.5) / 1e6 + tier[t];
  assert.equal(at(8192, 14, "1K"), forecast(8192 + 14 * 1120, "1K"));
  // Every call measured, at its own tier and reference count, at or under its reservation:
  // #869's 2K sheet past the cap ($0.1203), #914's costliest single call ($0.116372) and its
  // two-call 1K candidate ($0.176453 together).
  assert.ok(at(2300, 3, "2K") >= 0.1203);
  assert.ok(at(8192, 3, "2K") >= 0.116372);
  assert.ok(2 * at(8192, 5, "1K") >= 0.176453);
});

test("the other Gemini image models still forecast output at their 4,096-token cap (#1000)", () => {
  const empty = { promptBytes: 0, references: 0, imageSize: "2K" };
  const pro = resolve(PRO).imageModel!;
  assert.equal(pro.forecastOutputTokens, undefined);
  assert.equal(imageForecastUsd(pro, empty), (4096 * 12) / 1e6 + 0.1344);
  const nb21 = resolve("google/gemini-nano-banana-2.1").imageModel!;
  assert.equal(nb21.forecastOutputTokens, undefined);
  assert.equal(imageForecastUsd(nb21, empty), (4096 * 7.5) / 1e6 + 0.0504);
});

test("a Gemini image route without a size sends and forecasts its own tier, else 1K", async () => {
  const own4K = { providerOptions: { google: { imageConfig: { imageSize: "4K" } } } };
  const cases = [
    [{}, "1K"],
    [own4K, "4K"],
  ] as const;
  for (const [extra, imageSize] of cases) {
    const provider = scripted();
    const { caller, reserved } = callerOn(provider, extra, PRO);
    await caller.image("image", "a gem", []);
    assert.equal((provider.calls[0]!.request as ImageRequest).languageImage?.imageSize, imageSize);
    const model = resolve(PRO).imageModel!;
    const one = imageForecastUsd(model, { promptBytes: 5, references: 0, imageSize });
    assert.deepEqual(reserved, [one]);
    const worst = imageForecastUsd(model, { promptBytes: 8192, references: 14, imageSize });
    assert.equal(resolve(PRO, extra).estimatedCostUsd, worst);
  }
});

test("a ratio in a Gemini route's own options is checked, the model's own form first", async () => {
  const config = (aspectRatio: string) => ({ imageConfig: { aspectRatio } });
  const format = (aspectRatio: string) => ({ responseFormat: [{ type: "image", aspectRatio }] });
  const own = (google: object) => ({ providerOptions: { google } });
  for (const bad of ["5:3", "16/9", "wide", "16:9:5", "-16:-9", "1.5:1"])
    assert.throws(() => resolve(NB3, own(config(bad))), refused);
  const cases = [
    [NB3, { ...config("1:1"), ...format("32:18") }, "16:9"],
    [PRO, { ...config("16:9"), ...format("1:1") }, "16:9"],
  ] as const;
  for (const [model, google, aspectRatio] of cases) {
    const provider = scripted();
    await callerOn(provider, own(google), model).caller.image("image", "a gem", []);
    const sent = (provider.calls[0]!.request as ImageRequest).languageImage;
    assert.deepEqual(sent, { aspectRatio, imageSize: "1K", maxOutputTokens: 4096 });
  }
});

test("a route the model would reject is refused: ratio, size, seed", () => {
  for (const extra of [{ size: "1000x700" }, { size: "8192x8192" }, { supportsSeed: true }])
    assert.throws(() => resolve(NB3, extra), refused);
  assert.throws(() => resolve(PRO, { size: "512x4096" }), refused);
  assert.equal(resolve(NB3, { size: "512x4096" }).imageModel?.aspectRatios.includes("1:8"), true);
});

function callerOn(provider: ScriptedProvider, extra: object = { size: "1536x1024" }, model = NB3) {
  const reserved: number[] = [];
  const budget = new Budget(1);
  const reserve = budget.reserve.bind(budget);
  budget.reserve = (amount, ...rest) => (reserved.push(amount), reserve(amount, ...rest));
  const routes = { image: resolve(model, { ...extra }) } as unknown as Routes;
  return { caller: new Caller({ provider, providerName: "gw", budget, routes }), reserved };
}

test("a Gemini image call sends its settings, no seed, and reserves its own forecast", async () => {
  const provider = scripted();
  const { caller, reserved } = callerOn(provider);
  await caller.image("image", "a gem", refs(2), 7);
  const sent = provider.calls[0]!.request as ImageRequest;
  const settings = { aspectRatio: "3:2", imageSize: "2K", maxOutputTokens: 4096 };
  assert.deepEqual(sent.languageImage, settings);
  assert.equal("seed" in sent, false);
  assert.deepEqual(caller.records[0]!.parameters["languageImage"], settings);
  const model = resolve(NB3).imageModel!;
  const promptBytes = Buffer.byteLength(sent.prompt);
  const one = imageForecastUsd(model, { promptBytes, references: 2, imageSize: "2K" });
  assert.deepEqual(reserved, [one]);
});

test("a Gemini image call's record keeps the token counts the gateway reported", async () => {
  const tokens = { input: 3943, output: 5443, reasoning: 3763 };
  const provider = new ScriptedProvider({
    image: () => ({ images: [PNG], tokens }),
    vision: () => ({ text: "" }),
  });
  const { caller } = callerOn(provider);
  await caller.image("image", "a gem", refs(1));
  assert.deepEqual(caller.records[0]!.tokens, tokens);
});

test("more references than the model takes is refused before the provider is called", async () => {
  const provider = scripted();
  await assert.rejects(callerOn(provider).caller.image("image", "a gem", refs(15)), refused);
  assert.equal(provider.calls.length, 0);
});

test("the gateway sends a Gemini image call in the form its model takes and returns its image", async () => {
  const seen: { url?: string; body?: Record<string, unknown> } = {};
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.url = req.url;
      seen.body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          content: [
            {
              type: "file",
              mediaType: "image/png",
              data: { type: "data", data: Buffer.from(PNG.bytes).toString("base64") },
            },
          ],
          finishReason: { unified: "stop", raw: "stop" },
          usage: { inputTokens: { total: 3943 }, outputTokens: { total: 5443, reasoning: 3763 } },
          providerMetadata: { gateway: { cost: "0.0504", generationId: "gen_img1" } },
          warnings: [],
        }),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  try {
    const gateway = new VercelGateway({
      apiKey: "test-key",
      baseURL: `http://127.0.0.1:${port}/v4/ai`,
    });
    const languageImage = { aspectRatio: "3:2", imageSize: "2K", maxOutputTokens: 4096 };
    const result = await gateway.generateImage({
      model: NB3,
      prompt: "a gem",
      references: [],
      languageImage,
    });
    assert.ok(seen.url?.endsWith("/language-model"));
    assert.equal(seen.body!["maxOutputTokens"], 4096);
    assert.deepEqual(
      (seen.body!["providerOptions"] as never as { google: { responseFormat: unknown } }).google
        .responseFormat,
      [{ type: "image", mimeType: "image/png", aspectRatio: "3:2", imageSize: "2K" }],
    );
    assert.deepEqual([...result.images[0]!.bytes], [...PNG.bytes]);
    assert.equal(result.requestId, "gen_img1");
    assert.equal(result.costUsd, 0.0504);
    assert.deepEqual(result.tokens, { input: 3943, output: 5443, reasoning: 3763 });
    // Gemini 3 Pro Image (and Nano Banana 2.1) take `imageConfig`; `responseFormat` is ignored.
    await gateway.generateImage({ model: PRO, prompt: "a gem", references: [], languageImage });
    assert.deepEqual(seen.body!["providerOptions"], {
      google: {
        responseModalities: ["IMAGE"],
        imageConfig: { aspectRatio: "3:2", imageSize: "2K" },
      },
    });
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test("the gateway sends a labelled Gemini image request's parts in order, each image after its label", async () => {
  let body: { prompt: { role: string; content: Record<string, unknown>[] }[] } | undefined;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          content: [
            {
              type: "file",
              mediaType: "image/png",
              data: { type: "data", data: Buffer.from(PNG.bytes).toString("base64") },
            },
          ],
          finishReason: { unified: "stop", raw: "stop" },
          usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
          providerMetadata: { gateway: { cost: "0.01", generationId: "gen_parts" } },
          warnings: [],
        }),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  try {
    const gateway = new VercelGateway({
      apiKey: "test-key",
      baseURL: `http://127.0.0.1:${port}/v4/ai`,
    });
    const image = (n: number) => ({ mediaType: "image/png", bytes: new Uint8Array([137, 80, n]) });
    const order = ["look", "style label", 0, "subject label", 1, "a gem"];
    await gateway.generateImage({
      model: NB3,
      prompt: "look\nstyle label\nsubject label\na gem",
      references: [image(1), image(2)],
      languageImage: { maxOutputTokens: 4096 },
      parts: order.map((p) => (typeof p === "number" ? { reference: p } : { text: p })),
    });
    // One user message: each text as sent, each file by its third byte (which reference).
    assert.equal(body!.prompt.length, 1);
    const shape = body!.prompt[0]!.content.map((p) =>
      p["type"] === "text"
        ? p["text"]
        : Buffer.from((p["data"] as { data: string }).data, "base64")[2],
    );
    assert.deepEqual(shape, ["look", "style label", 1, "subject label", 2, "a gem"]);
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test("through the gateway, a reported thinking level other than the one asked fails output-settings on lookdev and turnaround (#1020)", async () => {
  let level = "high";
  const bytes = Buffer.from(encodePng(createRaster(1024, 1024))).toString("base64");
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          content: [{ type: "file", mediaType: "image/png", data: { type: "data", data: bytes } }],
          finishReason: { unified: "stop", raw: "stop" },
          usage: { inputTokens: { total: 9 }, outputTokens: { total: 1309, reasoning: 189 } },
          providerMetadata: {
            gateway: { cost: "0.04", generationId: "gen_think" },
            google: { images: [{ thinkingLevel: level }] },
          },
          warnings: [],
        }),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  try {
    // Unpaid, so the call needs no declared limit: the output check is what is exercised.
    const provider = new VercelGateway({
      apiKey: "test-key",
      baseURL: `http://127.0.0.1:${port}/v4/ai`,
      billing: {
        adapter: "vercel-ai-gateway",
        providerId: "vercel-ai-gateway",
        paid: false,
        settle: "reported",
        reconcile: "lookup",
      },
    });
    const routes: Routes = {
      ...defaultRoutes,
      lookdev: { ...defaultRoutes["lookdev"]!, provider: "gw" },
      turnaround: { ...defaultRoutes["turnaround"]!, provider: "gw" },
    };
    for (const op of ["lookdev", "turnaround"]) {
      const caller = new Caller({ provider, providerName: "gw", budget: new Budget(10), routes });
      level = "high";
      const refused = await caller.image(op, "a fern", []).then(
        () => undefined,
        (error: unknown) => error,
      );
      assert.ok(refused instanceof OutputSettingsError, `${op}: ${String(refused)}`);
      assert.deepEqual(
        refused.mismatches.map((m) => [m.setting, m.asked, m.returned, m.source]),
        [["thinkingLevel", "low", "high", "reported"]],
        op,
      );
      level = "low";
      await caller.image(op, "a fern", []);
      assert.equal(caller.records.at(-1)?.output?.reported?.thinkingLevel, "low", op);
    }
  } finally {
    await new Promise((done) => server.close(done));
  }
});
