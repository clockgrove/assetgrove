/**
 * Image calls state every output option and are checked against what came back (#915): one real
 * call per image route that states options, through the product's Caller under the shared budget of
 * test/real/budget.ts. Each call's provenance must hold the asked settings beside what the provider
 * reports and what the image is, with no mismatch, and settle within its own reservation. One
 * deliberately mismatched call (`quality: "auto"`, which OpenAI makes as `low`) must fail the
 * `output-settings` check naming both values. Skips without AI_GATEWAY_API_KEY, and the direct
 * OpenAI adapter's rows without OPENAI_API_KEY;
 * AI_GATEWAY_BASE_URL, when set, is the gateway endpoint (a relay).
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { imageForecastUsd, languageImageSettings } from "../../src/image-model.ts";
import {
  collectOutputMismatches,
  imagePricingForecastUsd,
  OutputSettingsError,
  outputSettingsReason,
} from "../../src/image-output.ts";
import {
  defaultRoutes,
  GATEWAY_MODEL_ROUTES,
  OPENAI_DEFAULT_ROUTES,
  type Route,
  type Routes,
} from "../../src/routes.ts";
import type { LoadedReference } from "../../src/types.ts";
import { realBudget, skipWithout } from "./budget.ts";

function disc(
  role: string,
  rgb: [number, number, number],
  width = 64,
  height = 64,
): LoadedReference {
  const size = Math.min(width, height);
  const r = createRaster(width, height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const inside = (x - width / 2) ** 2 + (y - height / 2) ** 2 < (size / 3) ** 2;
      setPixel(r, x, y, inside ? [...rgb, 255] : [240, 240, 240, 255]);
    }
  const bytes = encodePng(r);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { role, path: "synthetic", mediaType: "image/png", bytes, sha256 };
}

interface Row {
  label: string;
  operation: string;
  route: Route;
  prompt: string;
  references: LoadedReference[];
  /** The settings the provider must report, when it reports them. */
  reports?: string[];
  /** The direct adapter the row calls, with the key it needs; the gateway's when absent. */
  direct?: { adapter: "openai"; keyEnv: "OPENAI_API_KEY" };
  /** The aspect ratio the call must ask, when the route derives it from the input. */
  asksRatio?: string;
  /** The deliberately mismatched row: the mismatch it must fail with. */
  mismatch?: { setting: string; asked: string; returned: string };
}

const red = () => disc("reference", [220, 30, 30]);
const prop = "a small round wooden stool, simple game prop illustration, plain light background";
const OPENAI_REPORTS = ["size", "quality", "background", "outputFormat"];
const gemini = (model: string): Route => GATEWAY_MODEL_ROUTES[model] as Route;
const OPENAI = { adapter: "openai", keyEnv: "OPENAI_API_KEY" } as const;
const openai = (operation: string): Route => OPENAI_DEFAULT_ROUTES[operation] as Route;

const rows: Row[] = [
  {
    label: "still (gpt-image-2)",
    operation: "still",
    route: defaultRoutes.still,
    prompt: prop,
    references: [],
    reports: OPENAI_REPORTS,
  },
  {
    label: "sheet (gpt-image-2)",
    operation: "sheet",
    route: defaultRoutes.sheet,
    prompt:
      "Animation contact sheet: a red disc rolling, 6 frames as 3 columns and 2 rows of equal cells on a plain light background, no text.",
    references: [red()],
    reports: OPENAI_REPORTS,
  },
  {
    label: "turnaround (gpt-image-2)",
    operation: "turnaround",
    route: defaultRoutes["turnaround"] as Route,
    prompt: "the red disc of the photo drawn from the front, the side and the back, in one row",
    references: [red()],
    reports: OPENAI_REPORTS,
  },
  {
    label: "lookdev (gpt-image-2)",
    operation: "lookdev",
    route: defaultRoutes["lookdev"] as Route,
    prompt: "repaint the grey disc of image 1 in the look of image 2: same shape, warmer colour",
    references: [disc("flat-lit render", [180, 180, 180]), red()],
    reports: OPENAI_REPORTS,
  },
  {
    label: "edit (flux-kontext-pro)",
    operation: "edit",
    route: defaultRoutes.edit,
    prompt: "make the disc blue",
    references: [red()],
  },
  {
    label: "still (gemini-nano-banana-3)",
    operation: "still",
    route: gemini("google/gemini-nano-banana-3"),
    prompt: prop,
    references: [],
  },
  {
    label: "still (gemini-nano-banana-2.1)",
    operation: "still",
    route: gemini("google/gemini-nano-banana-2.1"),
    prompt: prop,
    references: [],
  },
  {
    label: "still (gemini-3-pro-image)",
    operation: "still",
    route: gemini("google/gemini-3-pro-image"),
    prompt: prop,
    references: [],
  },
  {
    // An edit-role Gemini route asks the ratio of the image it edits (`Route.inputShaped`).
    label: "edit (gemini-nano-banana-3, ratio of its 96x64 input)",
    operation: "edit",
    route: { ...gemini("google/gemini-nano-banana-3"), inputShaped: true },
    prompt: "make the disc blue",
    references: [disc("reference", [220, 30, 30], 96, 64)],
    asksRatio: "3:2",
  },
  // The direct OpenAI adapter's routes read OpenAI's report through src/gateway/openai.ts.
  ...["still", "sheet", "turnaround", "lookdev", "edit"].map(
    (operation): Row => ({
      label: `${operation} (openai direct, gpt-image-2)`,
      operation,
      route: openai(operation),
      prompt: operation === "still" ? prop : "the red disc of image 1 on a plain light background",
      references: operation === "still" ? [] : [red()],
      reports: OPENAI_REPORTS,
      direct: OPENAI,
    }),
  ),
  {
    label: "deliberate mismatch: still asking quality auto (gpt-image-2)",
    operation: "still",
    route: {
      ...defaultRoutes.still,
      providerOptions: { openai: { quality: "auto", background: "opaque", outputFormat: "png" } },
    },
    prompt: prop,
    references: [],
    mismatch: { setting: "quality", asked: "auto", returned: "low" },
  },
];

/** The call's own worst case, as the Caller reserves it, so the run cap's check matches the call. */
function forecastOf(row: Row): number {
  const { route } = row;
  const promptBytes = Buffer.byteLength(row.prompt);
  if (route.imageModel !== undefined) {
    const sent = languageImageSettings(route.model, route.imageModel, route.size);
    assert.ok("settings" in sent);
    return imageForecastUsd(route.imageModel, {
      promptBytes,
      references: row.references.length,
      ...(sent.settings.imageSize !== undefined && { imageSize: sent.settings.imageSize }),
    });
  }
  if (route.imagePricing === undefined) return route.estimatedCostUsd;
  const quality = route.providerOptions?.["openai"]?.["quality"] as string | undefined;
  return imagePricingForecastUsd(route.imagePricing, {
    promptBytes,
    references: row.references.length,
    ...(route.size !== undefined && { size: route.size }),
    ...(quality !== undefined && { quality }),
  });
}

for (const row of rows) {
  const key = row.direct?.keyEnv ?? "AI_GATEWAY_API_KEY";
  test(`real image output: ${row.label}`, { skip: skipWithout(key) }, async () => {
    const baseURL = process.env["AI_GATEWAY_BASE_URL"];
    const share = realBudget().shareUsd;
    const limit = { kind: "key-budget", usd: share } as const;
    const rb = realBudget({
      providers: {
        ...(baseURL && { "vercel-ai-gateway": { limit, baseURL } }),
        ...(row.direct !== undefined && { [row.direct.adapter]: { limit } }),
      },
    });
    const configured = rb.provider(row.direct?.adapter ?? "vercel-ai-gateway");
    const forecastUsd = forecastOf(row);
    const route = { ...row.route, provider: configured.id };
    const routes = { ...defaultRoutes, [row.operation]: route } as Routes;
    const what = `real image output ${row.label}`;
    const { caller, budget } = rb.caller(configured, forecastUsd, what, routes);
    const reserved: number[] = [];
    const reserve = budget.reserve.bind(budget);
    budget.reserve = (amount, ...rest) => (reserved.push(amount), reserve(amount, ...rest));
    const call = () => caller.image(row.operation, row.prompt, row.references, 7);
    if (row.mismatch !== undefined) {
      // Where a flow has no candidate check, the output is refused naming both values.
      const refused = await rb.cleared(what, call).then(
        () => undefined,
        (error: unknown) => error,
      );
      assert.ok(refused instanceof OutputSettingsError, `refused: ${String(refused)}`);
      assert.deepEqual(
        refused.mismatches.map(({ setting, asked, returned }) => ({ setting, asked, returned })),
        [row.mismatch],
      );
      console.log(`${row.label}: ${refused.message}`);
    } else {
      const { mismatches } = await rb.cleared(what, () => collectOutputMismatches(call));
      assert.equal(outputSettingsReason(mismatches), undefined, JSON.stringify(mismatches));
    }
    const record = caller.records[0];
    assert.ok(record?.output, "the call records its output settings");
    const { requested, reported, returned } = record.output;
    console.log(
      `${row.label}: asked ${JSON.stringify(requested)}, reported ${JSON.stringify(reported ?? {})}, returned ${JSON.stringify(returned)}, $${record.costUsd.toFixed(4)} of $${reserved[0]?.toFixed(4)} reserved`,
    );
    if (row.asksRatio !== undefined) assert.equal(requested.aspectRatio, row.asksRatio);
    // The provider's own report sits beside the asked settings, and agrees on each it reports.
    for (const key of row.reports ?? []) {
      const asked = requested[key as keyof typeof requested];
      assert.ok(asked !== undefined, `${key} is asked`);
      if (row.mismatch?.setting === key) continue;
      assert.equal(reported?.[key as keyof typeof reported], asked, `${key} reported as asked`);
    }
    if (row.mismatch !== undefined)
      assert.deepEqual(
        record.output.mismatches?.map(({ setting, asked, returned }) => ({
          setting,
          asked,
          returned,
        })),
        [row.mismatch],
      );
    // Settled at or under the call's own reservation, so the run's cap holds (#869).
    assert.equal(reserved.length, 1);
    assert.ok(record.costUsd <= reserved[0]!, `cost ${record.costUsd} within ${reserved[0]}`);
  });
}
