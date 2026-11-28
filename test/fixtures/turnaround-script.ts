/**
 * A provider script module for `--provider-script`: a turnaround's candidate 1 is a clean 2 x 2
 * sheet, candidate 2 has an empty back cell; any other image prompt is a later still stage's.
 */
import { createRaster, encodePng, getPixel, setPixel } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { drawSubject } from "./synthetic.ts";

const CELL = 128;
const CHECKS = ["transparency", "frame-count", "identity", "perspective"];

function sheet(emptyCell?: number): Raster {
  const out = createRaster(CELL * 2, CELL * 2);
  for (let cell = 0; cell < 4; cell++) {
    const part = drawSubject(CELL, cell === emptyCell ? -1000 : 0);
    for (let y = 0; y < CELL; y++)
      for (let x = 0; x < CELL; x++) {
        setPixel(out, (cell % 2) * CELL + x, Math.floor(cell / 2) * CELL + y, getPixel(part, x, y));
      }
  }
  return out;
}

export default {
  image: (request: { prompt: string }) => {
    const raster = request.prompt.includes("Candidate 1 of")
      ? sheet()
      : request.prompt.includes("Candidate 2 of")
        ? sheet(3)
        : drawSubject(96);
    return { images: [{ mediaType: "image/png", bytes: encodePng(raster) }] };
  },
  decide: () => {
    throw new Error("the provider script has no decide answer");
  },
  vision: () => ({
    text:
      "```json\n" +
      JSON.stringify({ checks: CHECKS.map((check) => ({ check, passed: true, reason: "ok" })) }) +
      "\n```",
  }),
};
