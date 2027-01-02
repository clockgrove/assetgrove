/**
 * A provider script module for `--provider-script`: a turnaround's candidate 1 is a clean 2 x 2
 * sheet whose four cells each mark the figure with their own pixel (so each view has its own bytes),
 * candidate 2 has an empty back cell; any other image prompt is a later still stage's. An
 * identity decision scores 3 of 4.
 */
import { createRaster, encodePng, getPixel, setPixel } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { painted } from "./turnaround-ground.ts";
import { drawSubject } from "./synthetic.ts";

const CELL = 128;
const CHECKS = ["background", "frame-count", "identity", "perspective"];

function sheet(emptyCell?: number): Raster {
  const out = createRaster(CELL * 2, CELL * 2);
  for (let cell = 0; cell < 4; cell++) {
    const part = drawSubject(CELL, cell === emptyCell ? -1000 : 0);
    // A mark inside the body, its own per cell, so no two views share their bytes.
    if (cell !== emptyCell)
      setPixel(part, CELL / 2 + cell * 4, Math.round(CELL * 0.6), [90 + cell * 5, 100, 110, 255]);
    for (let y = 0; y < CELL; y++)
      for (let x = 0; x < CELL; x++) {
        setPixel(out, (cell % 2) * CELL + x, Math.floor(cell / 2) * CELL + y, getPixel(part, x, y));
      }
  }
  return out;
}

export default {
  image: (request: { prompt: string }) => {
    const bytes = request.prompt.includes("Candidate 1 of")
      ? painted(request.prompt, sheet())
      : request.prompt.includes("Candidate 2 of")
        ? painted(request.prompt, sheet(3))
        : encodePng(drawSubject(96));
    return { images: [{ mediaType: "image/png", bytes }] };
  },
  // Stage's `holes` check on a cut-out still is a Boolean: nothing is missing.
  decide: (request: { operation?: string }) =>
    request.operation === "holes"
      ? { answer: { type: "boolean", probability: 0 } }
      : { answer: { type: "score", score: 3 }, confidence: 0.7 },
  vision: (request: { prompt: string }) =>
    request.prompt.includes("turnaround grid")
      ? {
          text: JSON.stringify({ facing: ["front", "three-quarter", "side", "back"], items: [] }),
          costUsd: 0,
        }
      : {
          text:
            "```json\n" +
            JSON.stringify({
              contents: { missing: [], forbidden: [], copied: [] },
              checks: CHECKS.map((check) => ({ check, passed: true, reason: "ok" })),
            }) +
            "\n```",
        },
};
