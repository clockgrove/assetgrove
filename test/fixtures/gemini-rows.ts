import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { imageForecastUsd, languageImageSettings } from "../../src/image-model.ts";
import { GATEWAY_MODEL_ROUTES } from "../../src/routes.ts";
import type { LoadedReference } from "../../src/types.ts";

function disc(role: string, rgb: [number, number, number]): LoadedReference {
  const size = 64;
  const r = createRaster(size, size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const inside = (x - size / 2) ** 2 + (y - size / 2) ** 2 < (size / 3) ** 2;
      setPixel(r, x, y, inside ? [...rgb, 255] : [240, 240, 240, 255]);
    }
  const bytes = encodePng(r);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { role, path: "synthetic", mediaType: "image/png", bytes, sha256 };
}

interface Row {
  model: string;
  operation: string;
  label?: string;
  size?: string;
  prompt: string;
  references?: LoadedReference[];
  providerOptions?: Record<string, Record<string, unknown>>;
}

const NB3 = "google/gemini-nano-banana-3";
const red = () => disc("reference", [220, 30, 30]);
const prop = "a small round wooden stool, simple game prop illustration, plain background";

const rows: Row[] = [
  {
    // A 2K sheet with references, as the bench sent: its thinking ran past the cap.
    model: NB3,
    operation: "sheet",
    size: "1536x1024",
    prompt:
      "Animation contact sheet: one complete walk cycle of 6 frames of the red disc of the references as a small rolling creature, as a sprite sheet of 3 columns and 2 rows of equal cells, frames in reading order. The same character in every frame: identical design, colours, proportions and scale, feet on one ground line. Reference images, in order: approved turnaround, perspective sample, palette swatch. Plain flat light background, no grid lines, no text.",
    references: [red(), disc("perspective", [200, 60, 60]), disc("palette", [60, 60, 200])],
  },
  { model: NB3, operation: "still", size: "1024x1024", prompt: prop },
  {
    model: NB3,
    operation: "lookdev",
    size: "1024x1024",
    prompt: "repaint the disc in image 1 in the look of image 2: same shape, warmer colour",
    references: [disc("flat-lit render", [180, 180, 180]), red()],
  },
  {
    model: NB3,
    operation: "turnaround",
    size: "1344x576",
    prompt: "the red disc of the photos drawn from the front, the side and the back, in one row",
    references: [red(), red()],
  },
  { model: NB3, operation: "edit", prompt: "make the disc blue", references: [red()] },
  {
    model: NB3,
    operation: "still",
    label: "transparent background",
    size: "1024x1024",
    prompt: prop,
    providerOptions: { google: { responseFormat: [{ type: "image", background: "transparent" }] } },
  },
  { model: "google/gemini-nano-banana-2.1", operation: "still", size: "1024x1024", prompt: prop },
  {
    model: "google/gemini-3-pro-image",
    operation: "edit",
    size: "1536x1024",
    prompt: "make the disc green",
    references: [red()],
  },
];

export const geminiRows = rows.map((row) => {
  const known = GATEWAY_MODEL_ROUTES[row.model];
  assert.ok(known?.imageModel);
  const sent = languageImageSettings(row.model, known.imageModel, row.size, row.providerOptions);
  assert.ok("settings" in sent);
  const imageSize = sent.settings.imageSize ?? "1K";
  const route = {
    ...known,
    imageModel: known.imageModel,
    // The row's own forecast, as the Caller reserves it, so the run cap's check matches the call.
    estimatedCostUsd: imageForecastUsd(known.imageModel, {
      promptBytes: Buffer.byteLength(row.prompt),
      references: row.references?.length ?? 0,
      imageSize,
    }),
    ...(row.size !== undefined && { size: row.size }),
    ...(row.providerOptions !== undefined && { providerOptions: row.providerOptions }),
  };
  return { row, route, imageSize, sent };
});
