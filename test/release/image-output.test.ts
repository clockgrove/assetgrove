import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import type { ImageRequest } from "../../src/gateway/provider.ts";
import { imageGenerators } from "../../src/generators/image.ts";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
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
  GPT_IMAGE_2_PRICING,
  OPENAI_DEFAULT_ROUTES,
  resolveRoute,
  roleOf,
  type Route,
} from "../../src/routes.ts";
import { scriptedProvider, syntheticWorld } from "../fixtures/synthetic.ts";

const imageRoutes: Array<[string, Route]> = [
  ...Object.entries(defaultRoutes).map(([op, r]) => [`core ${op}`, r] as [string, Route]),
  ...Object.entries(OPENAI_DEFAULT_ROUTES).map(([op, r]) => [`openai ${op}`, r] as [string, Route]),
].filter(([name]) => ["image", "edit"].includes(roleOf(name.split(" ")[1]!) ?? ""));

test("every image route states each output option its model takes, or names why it cannot", () => {
  const routes = [
    ...imageRoutes,
    ...Object.entries(GATEWAY_MODEL_ROUTES).map(([m, r]) => [`gateway ${m}`, r] as const),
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
    if (/gpt-image-2$/.test(route.model)) {
      assert.equal(asked.quality, "high", name);
      assert.ok(route.imagePricing, `${name} forecasts from token prices`);
    }
  }
});

test("gpt-image-2 forecasts cover what high quality was billed, and an unstated quality is forecast as high", () => {
  // Bills measured on 2026-12-11 through the gateway: two 1024x1024 references and a 15-byte
  // prompt at 1024x1024, and one 2048x2048 reference at 1536x1024, both at high.
  const square = { promptBytes: 15, references: 2, size: "1024x1024", quality: "high" };
  assert.ok(imagePricingForecastUsd(GPT_IMAGE_2_PRICING, square) >= 0.227179);
  const wide = { promptBytes: 15, references: 1, size: "1536x1024", quality: "high" };
  assert.ok(imagePricingForecastUsd(GPT_IMAGE_2_PRICING, wide) >= 0.176883);
  for (const quality of ["auto", undefined])
    assert.equal(
      imagePricingForecastUsd(GPT_IMAGE_2_PRICING, { ...square, ...(quality && { quality }) }),
      imagePricingForecastUsd(GPT_IMAGE_2_PRICING, square),
    );
  // The plan estimate is the worst case: the plan prompt allowance and 16 references, at high.
  const worst = { promptBytes: 8192, references: 16, quality: "high" };
  assert.equal(
    OPENAI_DEFAULT_ROUTES["still"]!.estimatedCostUsd,
    imagePricingForecastUsd(GPT_IMAGE_2_PRICING, { ...worst, size: "1024x1024" }),
  );
  assert.equal(
    OPENAI_DEFAULT_ROUTES["sheet"]!.estimatedCostUsd,
    imagePricingForecastUsd(GPT_IMAGE_2_PRICING, { ...worst, size: "1536x1024" }),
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
    background: "opaque",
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

const gateway = [{ id: "gateway", adapter: gatewayAdapter }];
/** The `operation` route of settings whose `field` entry `key` routes to the gateway. */
const viaSettings = (operation: string, route: object, field = "routes", key = operation) =>
  resolveRoute(
    { routes: {}, roles: {}, [field]: { [key]: { provider: "gateway", ...route } } },
    operation,
    gateway,
  );

test("a gpt-image-2 route built from settings still asks high quality, its other output options and a size", () => {
  const model = "openai/gpt-image-2";
  const changedPair = viaSettings("edit", { model, estimatedCostUsd: 0.25 });
  const options = { openai: { user: "me", quality: "medium" } };
  const replaced = viaSettings("still", {
    model,
    estimatedCostUsd: 0.25,
    providerOptions: options,
  });
  const asked = { size: "1024x1024", background: "opaque", outputFormat: "png" };
  assert.deepEqual(requestedOutput(changedPair), { ...asked, quality: "high" });
  // The settings' own options win; the ones they leave out are still asked.
  assert.deepEqual(requestedOutput(replaced), { ...asked, quality: "medium" });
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

test("a low-thinking call sends and records its level beside the thinking tokens reported, and a reported other level fails output-settings (#1020)", async () => {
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
