import assert from "node:assert/strict";
import { OPENAI_IMAGE_PRICES } from "../../src/openai-image.ts";
import { IMAGE_PLAN_PROMPT_BYTES } from "../../src/image-model.ts";
import { createHash } from "node:crypto";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import {
  defaultRoutes,
  imageCallEstimateUsd,
  GATEWAY_MODEL_ROUTES,
  OPENAI_DEFAULT_ROUTES,
  type Route,
  resolveRoute,
} from "../../src/routes.ts";
import type { LoadedReference } from "../../src/types.ts";
import { gatewayAdapter } from "../../src/providers/adapter.ts";

const gateway = [{ id: "gateway", adapter: gatewayAdapter }];
/** The `operation` route of settings whose `field` entry `key` routes to the gateway. */
export const viaSettings = (operation: string, route: object, field = "routes", key = operation) =>
  resolveRoute(
    { routes: {}, roles: {}, [field]: { [key]: { provider: "gateway", ...route } } },
    operation,
    gateway,
  );

export const openaiStills = Array.from(OPENAI_IMAGE_PRICES.keys(), (name) =>
  viaSettings("still", { model: "openai/" + name }),
);

export const fluxStill = viaSettings("still", {
  model: "bfl/flux-3-image-klein",
  size: "768x768",
  estimatedCostUsd: 0.02,
});
const gpt = (op: string, quality = "high") =>
  viaSettings(op, {
    model: "openai/gpt-image-2.6-sunburst",
    providerOptions: { openai: { quality } },
  });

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

export interface Row {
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

export function outputForecast({ route, prompt, references }: Row): number {
  assert.ok(Buffer.byteLength(prompt) <= IMAGE_PLAN_PROMPT_BYTES);
  return imageCallEstimateUsd(route, references.length);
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

export const imageOutputRows: Row[] = [
  ...GPT_OPERATIONS.map((op) =>
    row("gpt-image-2.6-sunburst", op, gpt(op), { reports: OPENAI_REPORTS }),
  ),
  row("gemini-nano-banana-3", "edit", defaultRoutes.edit),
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
    row("openai direct, gpt-image-2.6-sunburst", op, OPENAI_DEFAULT_ROUTES[op] as Route, {
      reports: OPENAI_REPORTS,
      direct: true,
    }),
  ),
  row("gpt-image-2.6-sunburst", "still", gpt("still", "auto"), {
    label: "deliberate mismatch: still asking quality auto (gpt-image-2.6-sunburst)",
    reports: OPENAI_REPORTS,
    mismatch: { setting: "quality", asked: "auto", returned: "low" },
  }),
];
