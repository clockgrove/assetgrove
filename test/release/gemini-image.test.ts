/**
 * Image operations routed to the gateway's Gemini image models: the route carries the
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
import { defaultRoutes, resolveRoute } from "../../src/routes.ts";
import type { Routes } from "../../src/routes.ts";

const providers = [{ id: "gw", adapter: gatewayAdapter }];

const NB3 = "google/gemini-nano-banana-3";

const PRO = "google/gemini-3-pro-image";

const PNG = { mediaType: "image/png", bytes: encodePng(createRaster(1, 1)) };

const resolve = (model: string, extra: Record<string, unknown> = {}) =>
  resolveRoute(
    { routes: {}, roles: { edit: { provider: "gw", model, ...extra } } } as never,
    "edit",
    providers,
  );

const refs = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ ...PNG, role: "r", path: `r${i}`, sha256: `${i}` }));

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

test("Nano Banana 3 sends a 4,096-token cap and forecasts thinking at 8,192", () => {
  const model = resolve(NB3).imageModel!;
  assert.deepEqual([model.maxOutputTokens, model.forecastOutputTokens], [4096, 8192]);
  const at = (promptBytes: number, references: number, imageSize: string) =>
    imageForecastUsd(model, { promptBytes, references, imageSize });
  const tier = { "1K": 0.0336, "2K": 0.0504 };
  const forecast = (input: number, t: keyof typeof tier) =>
    (input * 1.5 + 8192 * 7.5) / 1e6 + tier[t];
  assert.equal(at(8192, 14, "1K"), forecast(8192 + 14 * 1120, "1K"));
  // Every call measured, at its own tier and reference count, at or under its reservation:
  // a 2K sheet past the cap ($0.1203), the costliest single call ($0.116372) and its
  // two-call 1K candidate ($0.176453 together).
  assert.ok(at(2300, 3, "2K") >= 0.1203);
  assert.ok(at(8192, 3, "2K") >= 0.116372);
  assert.ok(2 * at(8192, 5, "1K") >= 0.176453);
});

test("the other Gemini image models still forecast output at their 4,096-token cap", () => {
  const empty = { promptBytes: 0, references: 0, imageSize: "2K" };
  const pro = resolve(PRO).imageModel!;
  assert.equal(pro.forecastOutputTokens, undefined);
  assert.equal(imageForecastUsd(pro, empty), (4096 * 12) / 1e6 + 0.1344);
  const nb21 = resolve("google/gemini-nano-banana-2.1").imageModel!;
  assert.equal(nb21.forecastOutputTokens, undefined);
  assert.equal(imageForecastUsd(nb21, empty), (4096 * 7.5) / 1e6 + 0.0504);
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
  const tokens = { input: 3943, output: 5443, reasoning: 3763 };
  const provider = new ScriptedProvider({
    image: () => ({ images: [PNG], tokens }),
    vision: () => ({ text: "" }),
  });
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
  assert.deepEqual(caller.records[0]!.tokens, tokens);
});

/**
 * A stub gateway on loopback: each language-model call is answered with `answer()`'s image and
 * fields, its URL and body kept in `seen`; `use` gets the base URL.
 */
async function stubGateway(
  answer: () => { bytes: Uint8Array } & Record<string, unknown>,
  use: (baseURL: string, seen: { url?: string; body: Record<string, unknown> }[]) => Promise<void>,
): Promise<void> {
  const seen: { url?: string; body: Record<string, unknown> }[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      const { bytes, ...rest } = answer();
      const data = { type: "data", data: Buffer.from(bytes).toString("base64") };
      const content = [{ type: "file", mediaType: "image/png", data }];
      const finishReason = { unified: "stop", raw: "stop" };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ content, finishReason, warnings: [], ...rest }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  try {
    await use(`http://127.0.0.1:${port}/v4/ai`, seen);
  } finally {
    await new Promise((done) => server.close(done));
  }
}

test("through the gateway, a reported thinking level other than the one asked fails output-settings on lookdev and turnaround", async () => {
  let level = "high";
  const answer = () => ({
    bytes: encodePng(createRaster(1024, 1024)),
    usage: { inputTokens: { total: 9 }, outputTokens: { total: 1309, reasoning: 189 } },
    providerMetadata: {
      gateway: { cost: "0.04", generationId: "gen_think" },
      google: { images: [{ thinkingLevel: level }] },
    },
  });
  await stubGateway(answer, async (baseURL) => {
    // Unpaid, so the call needs no declared limit: the output check is what is exercised.
    const billing = { adapter: "vercel-ai-gateway", providerId: "vercel-ai-gateway" };
    const provider = new VercelGateway({
      apiKey: "test-key",
      baseURL,
      billing: { ...billing, paid: false, settle: "reported", reconcile: "lookup" },
    });
    const routes: Routes = {
      ...defaultRoutes,
      lookdev: { ...defaultRoutes["lookdev"]!, provider: "gw" },
      turnaround: { ...defaultRoutes["turnaround"]!, provider: "gw" },
    };
    for (const op of ["lookdev", "turnaround"]) {
      const caller = new Caller({ provider, providerName: "gw", budget: new Budget(10), routes });
      level = "high";
      const refused = await caller.image(op, "a fern", []).catch((error: unknown) => error);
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
  });
});
