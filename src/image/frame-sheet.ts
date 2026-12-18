/** A contact sheet of a loop's frames: what a person looks at to judge motion they cannot play. */
import { drawText, textWidth } from "./digits.ts";
import { createRaster } from "./raster.ts";
import type { Raster } from "./raster.ts";
import { resampleTo } from "./resample.ts";

/** The frames a sheet shows at most. */
const MAX_FRAMES = 8;
const COLUMNS = 4;
/** Each frame is scaled to fit this square; matches PREVIEW_MIN_PX (src/contact.ts imports the renderer, so it is not imported here). */
const CELL_PX = 256;
const PAD = 8;
const LABEL_SCALE = 2;
const LABEL_H = 5 * LABEL_SCALE + PAD;
const BACKDROP = [0xee, 0xee, 0xee, 255];
const INK = [0x22, 0x22, 0x22, 255];

/** The indexes of up to MAX_FRAMES of `total` frames, spread over the cycle, the first included. */
function spread(total: number): number[] {
  const count = Math.min(MAX_FRAMES, total);
  return [...new Set(Array.from({ length: count }, (_, k) => Math.round((k * total) / count)))];
}

function paint(r: Raster, image: Raster, x: number, y: number): void {
  for (let j = 0; j < image.height; j++)
    for (let i = 0; i < image.width; i++) {
      const s = (j * image.width + i) * 4;
      const a = (image.data[s + 3] as number) / 255;
      const d = ((y + j) * r.width + x + i) * 4;
      for (let c = 0; c < 3; c++)
        r.data[d + c] = Math.round(
          (image.data[s + c] as number) * a + (r.data[d + c] as number) * (1 - a),
        );
    }
}

/**
 * Up to 8 of a loop's `frames`, spread evenly over its cycle from the first, four to a row, each
 * fit to a square and numbered with its 1-based index above it, in reading order.
 */
export function renderFrameSheet(frames: Raster[]): Raster {
  const picked = spread(frames.length);
  const rows = Math.max(1, Math.ceil(picked.length / COLUMNS));
  const columns = Math.min(COLUMNS, Math.max(1, picked.length));
  const pitchX = CELL_PX + PAD;
  const pitchY = LABEL_H + CELL_PX + PAD;
  const sheet = createRaster(
    Math.max(PAD + columns * pitchX, CELL_PX),
    Math.max(PAD + rows * pitchY, CELL_PX),
  );
  for (let i = 0; i < sheet.data.length; i += 4) sheet.data.set(BACKDROP, i);
  picked.forEach((index, n) => {
    const frame = frames[index] as Raster;
    const x = PAD + (n % COLUMNS) * pitchX;
    const y = PAD + Math.floor(n / COLUMNS) * pitchY;
    const label = String(index + 1);
    drawText(
      sheet,
      label,
      x + Math.floor((CELL_PX - textWidth(label, LABEL_SCALE)) / 2),
      y,
      LABEL_SCALE,
      INK,
    );
    const scale = Math.min(CELL_PX / frame.width, CELL_PX / frame.height);
    const size = {
      width: Math.max(1, Math.round(frame.width * scale)),
      height: Math.max(1, Math.round(frame.height * scale)),
    };
    const fitted = resampleTo(
      frame,
      scale,
      { x: 0, y: 0 },
      size,
      scale < 1 ? "antialiased" : "crisp",
    );
    paint(
      sheet,
      fitted,
      x + Math.floor((CELL_PX - size.width) / 2),
      y + LABEL_H + Math.floor((CELL_PX - size.height) / 2),
    );
  });
  return sheet;
}
