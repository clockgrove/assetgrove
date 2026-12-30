import type { Script } from "../../src/gateway/scripted.ts";
import { referenceView } from "./scripted-views.ts";
import { decodeImage, encodePng } from "../../src/image/raster.ts";

const REGIONS = ["face", "cheek", "head", "neck", "body", "leg", "tail"];

const FACE = JSON.stringify({
  eyes: [
    { x: 240, y: 250, r: 45 },
    { x: 270, y: 250, r: 45 },
  ],
  nose: { x: 255, y: 240, r: 12 },
});
const NOTHING = JSON.stringify({ eyes: [], nose: null });

/**
 * The face the close-up shows: each of FACE's eyes and its nose whose centre pixel is figure (unlike
 * the background corner in some channel); no eye shown is no face.
 */
function locateFace(bytes: Uint8Array): string {
  const r = decodeImage(bytes);
  const shown = ({ x, y }: { x: number; y: number }) => {
    const o = (Math.round(y) * r.width + Math.round(x)) * 4;
    return [0, 1, 2].some((c) => r.data[o + c] !== r.data[c]);
  };
  const face = JSON.parse(FACE) as {
    eyes: Array<{ x: number; y: number; r: number }>;
    nose: { x: number; y: number; r: number };
  };
  const eyes = face.eyes.filter(shown);
  if (eyes.length === 0) return NOTHING;
  return JSON.stringify({ eyes, nose: shown(face.nose) ? face.nose : null });
}

const script: Script = {
  referenceView,
  image(request) {
    const render = decodeImage(request.references[0]!.bytes);
    for (let i = 0; i < render.data.length; i += 4) {
      const grey = render.data[i]! === 216 && render.data[i + 1]! === 216;
      if (grey) continue;
      render.data[i] = Math.min(255, render.data[i]! + 40);
      render.data[i + 2] = Math.max(0, render.data[i + 2]! - 20);
    }
    return { images: [{ mediaType: "image/png", bytes: encodePng(render) }], costUsd: 0.04 };
  },
  vision(request) {
    if (request.prompt.includes('"markings"')) {
      return { text: JSON.stringify({ markings: [] }), costUsd: 0.001 };
    }
    if (request.prompt.includes('"eyes"')) {
      const seen = locateFace(request.images[0]!.bytes);
      return { text: seen, costUsd: 0.001 };
    }
    const winter = /winter coat/.test(request.prompt);
    const lengthMm = Object.fromEntries(
      REGIONS.map((r) => [r, (r === "face" ? 4 : r === "tail" ? 40 : 20) * (winter ? 1.6 : 1)]),
    );
    const density = Object.fromEntries(REGIONS.map((r) => [r, winter ? 0.9 : 0.6]));
    return {
      text: JSON.stringify({
        lengthMm,
        density,
        tint: winter ? { color: "#e8ecf2", tipWeight: 0.7 } : null,
      }),
      costUsd: 0.001,
    };
  },
  decide(_request, index) {
    return {
      answer: { type: "score", score: index % 2 === 0 ? 3.6 : 2.2 },
      confidence: 0.7,
      costUsd: 0.00002,
    };
  },
};

export default script;
