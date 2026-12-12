/**
 * Image calls state every output option and are checked against what came back (#915): one real
 * call per image route that states options, through the product's Caller under the shared budget of
 * test/real/budget.ts. Each call's provenance must hold the asked settings beside what the provider
 * reports and what the image is, with no mismatch, and settle within its own reservation. One
 * deliberately mismatched call (`quality: "auto"`, which OpenAI makes as `low`) must fail the
 * `output-settings` check naming both values. Skips without VERCEL_AI_GATEWAY_API_KEY, and the direct
 * OpenAI adapter's rows without OPENAI_API_KEY;
 * AI_GATEWAY_BASE_URL, when set, is the gateway endpoint (a relay).
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import {
  collectOutputMismatches,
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
  /** The direct OpenAI adapter's row, which needs OPENAI_API_KEY; the gateway's when absent. */
  direct?: true;
  /** The deliberately mismatched row: the mismatch it must fail with. */
  mismatch?: { setting: string; asked: string; returned: string };
}

const red = () => disc("reference", [220, 30, 30]);
const prop = "a small round wooden stool, simple game prop illustration, plain light background";
const OPENAI_REPORTS = ["size", "quality", "background", "outputFormat"];
const gemini = (model: string): Route => GATEWAY_MODEL_ROUTES[`google/${model}`] as Route;
/** Each operation's prompt and references; a still is the prop, with none. */
const asks: Record<string, Pick<Row, "prompt" | "references">> = {
  still: { prompt: prop, references: [] },
  sheet: {
    prompt:
      "Animation contact sheet: a red disc rolling, 6 frames as 3 columns and 2 rows of equal cells on a plain light background, no text.",
    references: [red()],
  },
  turnaround: {
    prompt: "the red disc of the photo drawn from the front, the side and the back, in one row",
    references: [red()],
  },
  lookdev: {
    prompt: "repaint the grey disc of image 1 in the look of image 2: same shape, warmer colour",
    references: [disc("flat-lit render", [180, 180, 180]), red()],
  },
  edit: { prompt: "make the disc blue", references: [red()] },
};
const row = (label: string, operation: string, route: Route, more: Partial<Row> = {}): Row => ({
  label: `${operation} (${label})`,
  operation,
  route,
  ...asks[operation]!,
  ...more,
});
const GPT_OPERATIONS = ["still", "sheet", "turnaround", "lookdev"];

const rows: Row[] = [
  ...GPT_OPERATIONS.map((op) =>
    row("gpt-image-2", op, defaultRoutes[op] as Route, { reports: OPENAI_REPORTS }),
  ),
  row("flux-kontext-pro", "edit", defaultRoutes.edit),
  ...["gemini-nano-banana-3", "gemini-nano-banana-2.1", "gemini-3-pro-image"].map((model) =>
    row(model, "still", gemini(model)),
  ),
  // An edit-role Gemini route asks the ratio of the image it edits (`Route.inputShaped`).
  row(
    "gemini-nano-banana-3, ratio of its 96x64 input",
    "edit",
    { ...gemini("gemini-nano-banana-3"), inputShaped: true },
    { references: [disc("reference", [220, 30, 30], 96, 64)] },
  ),
  // The direct OpenAI adapter's routes read OpenAI's report through src/gateway/openai.ts.
  ...[...GPT_OPERATIONS, "edit"].map((op) =>
    row("openai direct, gpt-image-2", op, OPENAI_DEFAULT_ROUTES[op] as Route, {
      reports: OPENAI_REPORTS,
      direct: true,
    }),
  ),
  row("gpt-image-2", "still", defaultRoutes.still, {
    label: "deliberate mismatch: still asking quality auto (gpt-image-2)",
    route: {
      ...defaultRoutes.still,
      providerOptions: { openai: { quality: "auto", background: "opaque", outputFormat: "png" } },
    },
    mismatch: { setting: "quality", asked: "auto", returned: "low" },
  }),
];

const named = (mismatches: readonly NonNullable<Row["mismatch"]>[] = []) =>
  mismatches.map(({ setting, asked, returned }) => ({ setting, asked, returned }));

for (const row of rows) {
  const adapter = row.direct ? "openai" : "vercel-ai-gateway";
  const key = ["VERCEL_AI_GATEWAY_API_KEY", "OPENAI_API_KEY"][row.direct ? 1 : 0]!;
  test(`real image output: ${row.label}`, { skip: skipWithout(key) }, async () => {
    const baseURL = process.env["AI_GATEWAY_BASE_URL"];
    const share = realBudget().shareUsd;
    const limit = { kind: "key-budget", usd: share } as const;
    const rb = realBudget({
      providers: {
        ...(baseURL && { "vercel-ai-gateway": { limit, baseURL } }),
        ...(row.direct && { openai: { limit } }),
      },
    });
    const configured = rb.provider(adapter);
    const route = { ...row.route, provider: configured.id };
    const routes = { ...defaultRoutes, [row.operation]: route } as Routes;
    const what = `real image output ${row.label}`;
    const { caller, budget } = rb.caller(configured, row.route.estimatedCostUsd, what, routes);
    const reserved: number[] = [];
    const reserve = budget.reserve.bind(budget);
    budget.reserve = (amount, ...rest) => (reserved.push(amount), reserve(amount, ...rest));
    const call = () => caller.image(row.operation, row.prompt, row.references, 7);
    if (row.mismatch !== undefined) {
      // Where a flow has no candidate check, the output is refused naming both values.
      const refused = await rb.cleared(what, call).catch((error: unknown) => error);
      assert.ok(refused instanceof OutputSettingsError, `refused: ${String(refused)}`);
      assert.deepEqual(named(refused.mismatches), [row.mismatch]);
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
    // The edit asks the ratio of its 96x64 input.
    if (row.route.inputShaped) assert.equal(requested.aspectRatio, "3:2");
    // The provider's own report sits beside the asked settings, and agrees on each it reports.
    for (const key of row.reports ?? []) {
      const asked = requested[key as keyof typeof requested];
      assert.ok(asked !== undefined, `${key} is asked`);
      if (row.mismatch?.setting === key) continue;
      assert.equal(reported?.[key as keyof typeof reported], asked, `${key} reported as asked`);
    }
    // Provenance keeps the mismatch with both values.
    if (row.mismatch !== undefined)
      assert.deepEqual(named(record.output.mismatches), [row.mismatch]);
    // Settled at or under the call's own reservation, so the run's cap holds (#869).
    assert.equal(reserved.length, 1);
    assert.ok(record.costUsd <= reserved[0]!, `cost ${record.costUsd} within ${reserved[0]}`);
  });
}
