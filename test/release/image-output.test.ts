import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import type { ImageRequest } from "../../src/gateway/provider.ts";
import { imageGenerators } from "../../src/generators/image.ts";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { createServer } from "node:http";
import { json } from "node:stream/consumers";
import { VercelGateway } from "../../src/gateway/vercel.ts";
import { fluxStill, imageOutputRows, viaSettings, type Row } from "../fixtures/image-routes.ts";
import { languageImageSettings } from "../../src/image-model.ts";
import {
  imagePricingForecastUsd,
  OUTPUT_OPTIONS,
  OutputSettingsError,
  requestedOutput,
} from "../../src/image-output.ts";
import { stage } from "../../src/loop.ts";
import {
  defaultRoutes,
  GATEWAY_MODEL_ROUTES,
  OPENAI_DEFAULT_ROUTES,
  type Routes,
  roleOf,
  type Route,
} from "../../src/routes.ts";
import { museVideo } from "../../src/muse-video.ts";
import { scriptedProvider, syntheticWorld } from "../fixtures/synthetic.ts";

const imageRoutes: Array<[string, Route]> = [
  ...Object.entries(defaultRoutes).map(([op, r]) => [`core ${op}`, r] as [string, Route]),
  ...Object.entries(OPENAI_DEFAULT_ROUTES).map(([op, r]) => [`openai ${op}`, r] as [string, Route]),
].filter(([name]) => ["image", "edit"].includes(roleOf(name.split(" ")[1]!) ?? ""));

test("every image route states each output option its model takes, or names why it cannot", () => {
  const routes = [
    ...imageRoutes,
    ...Object.entries(GATEWAY_MODEL_ROUTES)
      .filter(([m]) => m !== museVideo.model)
      .map(([m, r]) => [`gateway ${m}`, r] as const),
  ];
  assert.ok(routes.length >= 12);
  for (const [name, route] of routes) {
    const sent =
      route.imageModel === undefined
        ? undefined
        : languageImageSettings(route.model, route.imageModel, route.size, route.providerOptions);
    assert.ok(sent === undefined || "settings" in sent, name);
    const asked = requestedOutput(route, sent?.settings);
    for (const option of OUTPUT_OPTIONS) {
      const stated =
        option === "size"
          ? asked.size !== undefined || (asked.aspectRatio !== undefined && asked.imageSize)
          : asked[option] !== undefined;
      const why = route.unstatedOutput?.[option];
      assert.ok(Boolean(stated) !== Boolean(why), `${name} ${option}: stated or named, not both`);
    }
    if (/gpt-image-2\.[56]-(flare|sunburst)$/.test(route.model)) {
      assert.equal(asked.quality, "high", name);
      assert.ok(route.imagePricing, `${name} forecasts from token prices`);
    }
  }
});

test("gpt-image-2.6-sunburst forecasts cover what max quality costs, and an unstated quality is forecast as max", () => {
  // The maximum bound still covers the largest historical bills.
  const pricing = OPENAI_DEFAULT_ROUTES["still"]!.imagePricing!;
  const square = { promptBytes: 15, references: 2, size: "1024x1024", quality: "max" };
  assert.ok(imagePricingForecastUsd(pricing, square) >= 0.227179);
  const wide = { promptBytes: 15, references: 1, size: "1536x1024", quality: "max" };
  assert.ok(imagePricingForecastUsd(pricing, wide) >= 0.176883);
  for (const quality of ["auto", undefined])
    assert.equal(
      imagePricingForecastUsd(pricing, { ...square, ...(quality && { quality }) }),
      imagePricingForecastUsd(pricing, square),
    );
  // The plan estimate is the worst case: the plan prompt allowance and 16 references, at high.
  const worst = { promptBytes: 8192, references: 16, quality: "high" };
  assert.equal(
    OPENAI_DEFAULT_ROUTES["still"]!.estimatedCostUsd,
    imagePricingForecastUsd(pricing, { ...worst, size: "1024x1024" }),
  );
  assert.equal(
    OPENAI_DEFAULT_ROUTES["sheet"]!.estimatedCostUsd,
    imagePricingForecastUsd(pricing, { ...worst, size: "1536x1024" }),
  );
});

test("an image call whose provider reports other settings fails output-settings on the candidate, and provenance keeps both", async () => {
  const world = await syntheticWorld();
  const routes = {
    ...defaultRoutes,
    still: { ...OPENAI_DEFAULT_ROUTES["still"]!, size: "96x96" },
  };
  const run = (reported: { quality: string }) =>
    stage({
      specDir: world.dir,
      bible: world.bible,
      bibleDir: world.bibleDir,
      profile: world.profile,
      routes,
      providerName: "scripted",
      generators: imageGenerators,
      runsDir: world.runsDir,
      candidates: 1,
      provider: scriptedProvider({ reported: { size: "96x96", ...reported } }),
      spec: {
        kind: "still",
        assetId: "fern",
        animationFamily: "idle",
        frames: { width: 96, height: 96 },
      },
    }).then((r) => r.run);
  const kept = await run({ quality: "high" });
  const call = kept.candidates[0]!.provenance.calls.find((c) => c.operation === "still")!;
  assert.deepEqual(call.output?.requested, {
    size: "96x96",
    quality: "high",
    background: "transparent",
    outputFormat: "png",
  });
  assert.deepEqual(call.output?.reported, { size: "96x96", quality: "high" });
  assert.equal(call.output?.mismatches, undefined);
  assert.ok(kept.candidates[0]!.reasons.every((r) => r.check !== "output-settings"));

  const failed = await run({ quality: "low" });
  const rejected = failed.rejections?.[0];
  const reason = rejected?.reasons.find((r) => r.check === "output-settings");
  assert.equal(reason?.passed, false);
  assert.equal(reason?.source, "deterministic");
  const calls = rejected?.provenance?.calls ?? [];
  const mismatches = calls.find((c) => c.operation === "still")?.output?.mismatches;
  assert.deepEqual(mismatches, [
    { setting: "quality", asked: "high", returned: "low", source: "reported" },
  ]);
  assert.equal(failed.candidates.length, 0, "a mismatched candidate is never staged");
});

test("outside a candidate check, an image whose pixels differ from what was asked is refused after it is recorded", async () => {
  const transparent = createRaster(32, 32);
  const provider = new ScriptedProvider({
    outputChecked: true,
    image: () => ({ images: [{ mediaType: "image/png", bytes: encodePng(transparent) }] }),
    vision: () => ({ text: "" }),
  });
  const refusal = async (still: Route) => {
    const caller = new Caller({
      provider,
      providerName: "scripted",
      budget: new Budget(10),
      routes: { ...defaultRoutes, still },
    });
    const refused = await caller.image("still", "a fern", []).then(
      () => undefined,
      (error: unknown) => error,
    );
    assert.ok(refused instanceof OutputSettingsError);
    assert.equal(refused.check, "output-settings");
    assert.equal(caller.records.length, 1, "the call and its cost are recorded");
    return refused.mismatches.map(({ setting, asked, returned }) => [setting, asked, returned]);
  };
  // The default Nano Banana still asks a 1K image.
  assert.deepEqual(await refusal(defaultRoutes["still"]!), [["imageSize", "1K", "32x32"]]);
  // A route asking an opaque background refuses transparent pixels too.
  assert.deepEqual(await refusal(OPENAI_DEFAULT_ROUTES["still"]!), [
    ["size", "1024x1024", "32x32"],
    ["background", "opaque", "transparent"],
  ]);
});

test("a gpt-image-2.6-sunburst route built from settings still asks high quality, its other output options and a size", () => {
  const model = "openai/gpt-image-2.6-sunburst";
  const changedPair = viaSettings("edit", { model, estimatedCostUsd: 0.25 });
  const options = { openai: { user: "me", quality: "medium", output_format: "webp" } };
  const replaced = viaSettings("still", {
    model,
    estimatedCostUsd: 0.25,
    providerOptions: options,
  });
  const asked = { size: "1024x1024", background: "opaque", outputFormat: "png" };
  assert.deepEqual(requestedOutput(changedPair), { ...asked, quality: "high" });
  // The settings' own options win; the ones they leave out are still asked.
  assert.deepEqual(requestedOutput(replaced), {
    ...asked,
    quality: "medium",
    outputFormat: "webp",
  });
  assert.equal(replaced.providerOptions?.["openai"]?.["user"], "me");
  // Forecast from token prices at the route's own worst case, never below it.
  assert.equal(changedPair.estimatedCostUsd, OPENAI_DEFAULT_ROUTES["still"]!.estimatedCostUsd);
});

test("a Gemini edit route asks the ratio of the image it edits, not 1:1", async () => {
  const model = { model: "google/gemini-nano-banana-3" };
  const edit = viaSettings("edit", model, "roles");
  assert.equal(edit.inputShaped, true);
  assert.equal(viaSettings("still", model, "roles", "image").inputShaped, undefined);
  const png = (w: number, h: number) => encodePng(createRaster(w, h));
  const caller = new Caller({
    provider: new ScriptedProvider({
      image: () => ({ images: [{ mediaType: "image/png", bytes: png(48, 32) }] }),
      vision: () => ({ text: "" }),
    }),
    providerName: "scripted",
    budget: new Budget(10),
    routes: { ...defaultRoutes, edit: { ...edit, provider: "scripted" } },
  });
  for (const [w, h] of [
    [48, 32],
    [20, 36],
  ] as const)
    await caller.image("edit", "a fern", [
      { role: "subject", path: "p.png", mediaType: "image/png", sha256: `${w}`, bytes: png(w, h) },
    ]);
  assert.deepEqual(
    caller.records.map((r) => r.output?.requested.aspectRatio),
    ["3:2", "9:16"],
  );
});

test("a low-thinking call sends and records its level beside the thinking tokens reported, and a reported other level fails output-settings", async () => {
  let level: string | undefined;
  const provider = new ScriptedProvider({
    outputChecked: true,
    image: () => ({
      images: [{ mediaType: "image/png", bytes: encodePng(createRaster(1024, 1024)) }],
      tokens: { input: 9, output: 1309, reasoning: 189 },
      ...(level !== undefined && { reported: { thinkingLevel: level } }),
    }),
    vision: () => ({ text: "" }),
  });
  const caller = new Caller({
    provider,
    providerName: "scripted",
    budget: new Budget(10),
    routes: { ...defaultRoutes, lookdev: { ...defaultRoutes["lookdev"]!, provider: "scripted" } },
  });
  for (const reported of [undefined, "LOW"]) {
    level = reported;
    await caller.image("lookdev", "a fern", []);
  }
  const sent = provider.calls[0]?.request as ImageRequest;
  assert.deepEqual(sent.providerOptions?.["google"]?.["thinkingConfig"], { thinkingLevel: "low" });
  assert.deepEqual(
    caller.records.map((r) => [r.output?.requested.thinkingLevel, r.tokens?.reasoning]),
    [
      ["low", 189],
      ["low", 189],
    ],
  );
  assert.deepEqual(
    caller.records.map((r) => r.output?.mismatches),
    [undefined, undefined],
  );
  level = "high";
  const refused = await caller.image("lookdev", "a fern", []).then(
    () => undefined,
    (error: unknown) => error,
  );
  assert.ok(refused instanceof OutputSettingsError);
  assert.deepEqual(
    refused.mismatches.map(({ setting, asked, returned, source }) => [
      setting,
      asked,
      returned,
      source,
    ]),
    [["thinkingLevel", "low", "high", "reported"]],
  );
});

async function imageRequest(row: Omit<Row, "label">) {
  const { operation, route, prompt, references, mismatch } = row;
  const flux = route === fluxStill;
  const model = flux ? "bfl/flux-3-image-klein" : "openai/gpt-image-2.6-sunburst";
  const size = flux ? "768x768" : operation === "sheet" ? "1536x1024" : "1024x1024";
  const quality = mismatch ? "auto" : "high";
  const options = { quality, background: "opaque", outputFormat: "png" };
  const raster = flux
    ? createRaster(768, 768)
    : createRaster(operation === "sheet" ? 1536 : 1024, 1024);
  raster.data.fill(255);
  const reported = flux ? undefined : { size, ...options, quality: mismatch ? "low" : "high" };
  const requests: unknown[] = [];
  await using server = createServer(async (req, res) => {
    const body = (await json(req)) as Record<string, unknown>;
    requests.push([req.url, req.headers["ai-model-id"], body["size"], body["providerOptions"]]);
    const providerMetadata = {
      gateway: { cost: "0.01", generationId: "gen_image" },
      ...(!flux && { openai: { images: [reported] } }),
    };
    res.setHeader("content-type", "application/json");
    const images = [Buffer.from(encodePng(raster)).toString("base64")];
    res.end(JSON.stringify({ images, providerMetadata }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const adapter = "vercel-ai-gateway";
  const provider = new VercelGateway({
    apiKey: "test-key",
    baseURL: `http://127.0.0.1:${address.port}/v4/ai`,
    billing: {
      adapter,
      providerId: "gateway",
      paid: false,
      settle: "reported",
      reconcile: "lookup",
    },
  });
  const routes: Routes = { ...defaultRoutes, [operation]: route };
  const caller = new Caller({ provider, providerName: "gateway", budget: new Budget(10), routes });
  const call = caller.image(operation, prompt, references, 7);
  if (mismatch) {
    const error = await call.catch((e: unknown) => e);
    assert.ok(error instanceof OutputSettingsError);
    assert.deepEqual(error.mismatches, [
      { setting: "quality", asked: "auto", returned: "low", source: "reported" },
    ]);
    assert.deepEqual(caller.records[0]?.output?.mismatches, error.mismatches);
  } else await call;
  const sent = flux ? {} : { openai: options };
  assert.deepEqual(requests, [["/v4/ai/image-model", model, size, sent]]);
  assert.deepEqual(caller.records[0]?.output?.requested, flux ? { size } : { size, ...options });
  assert.deepEqual(caller.records[0]?.output?.reported, reported);
}

test("a configured Flux Klein still calls the gateway image API", () =>
  imageRequest({ operation: "still", route: fluxStill, prompt: "apple", references: [] }));

test("gateway GPT Image sends and records size and each output option for every live operation", async () => {
  const rows = imageOutputRows.filter((r) => !r.direct && r.reports && !r.mismatch);
  assert.deepEqual(
    rows.map((r) => r.operation),
    ["still", "sheet", "turnaround", "lookdev"],
  );
  for (const row of rows) await imageRequest(row);
});

test("gateway GPT Image refuses quality auto reported as low and records both", () =>
  imageRequest(imageOutputRows.find((r) => r.mismatch)!));
