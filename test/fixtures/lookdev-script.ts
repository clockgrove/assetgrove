/**
 * A scripted look-dev provider for tests and offline runs. Restyle calls answer with their render
 * warmed in colour (so the projected albedo visibly changes); the locate call puts both eyes and
 * the nose on the synthetic quadruped's head in the close-up (`SCRIPT_LOOKDEV_EYES` overrides the reply),
 * found from the render's own pixels: each part is named only where the image shows figure there (a
 * pixel unlike the background corner), with no contrast threshold of its own; groom calls
 * answer lengths per region, with a frosted tint for a season named `winter`. Markings calls name
 * no marking, unless `SCRIPT_LOOKDEV_MARKINGS` is `figure` (one marking, "patch", boxed, on the 0..1000 scale, on the middle
 * of each image's figure against its lower part), `vanished` (that marking on the reference only) or a literal reply.
 * `SCRIPT_LOOKDEV_MARKINGS_COUNT` names that many markings on the same boxes, and
 * `SCRIPT_LOOKDEV_MARKING_MISSING` has the marking of that name judged missing.
 * Marking decisions answer `kept` with probability 0.9, `missing` when markings are `vanished`;
 * `SCRIPT_LOOKDEV_MARKING` names the verdict (`kept`, `drifted` or `missing`) instead.
 */
import type { Script } from "../../src/gateway/scripted.ts";
import { referenceView } from "./scripted-views.ts";
import { decodeImage, encodePng } from "../../src/image/raster.ts";

const REGIONS = ["face", "cheek", "head", "neck", "body", "leg", "tail"];

/** The box, as fractions, of the pixels that differ from the image's corner colour. */
function figureBox(bytes: Uint8Array): [number, number, number, number] {
  const r = decodeImage(bytes);
  const bg = [r.data[0]!, r.data[1]!, r.data[2]!];
  let x0 = r.width;
  let y0 = r.height;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < r.height; y++)
    for (let x = 0; x < r.width; x++) {
      const o = (y * r.width + x) * 4;
      const d =
        Math.abs(r.data[o]! - bg[0]!) +
        Math.abs(r.data[o + 1]! - bg[1]!) +
        Math.abs(r.data[o + 2]! - bg[2]!);
      if (d <= 24) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + 1);
      y1 = Math.max(y1, y + 1);
    }
  return x1 <= x0 ? [0, 0, 1, 1] : [x0 / r.width, y0 / r.height, x1 / r.width, y1 / r.height];
}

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
      const markings = process.env["SCRIPT_LOOKDEV_MARKINGS"];
      if (!markings) return { text: JSON.stringify({ markings: [] }), costUsd: 0.001 };
      if (markings !== "figure" && markings !== "vanished") {
        return { text: markings, costUsd: 0.001 };
      }
      const boxes = request.images.map((ref, k) => {
        // `vanished`: the reference shows the marking and no render does.
        if (markings === "vanished" && k > 0) return null;
        const [x0, y0, x1, y1] = figureBox(ref.bytes);
        const w = x1 - x0;
        const h = y1 - y0;
        const scale = ([bx0, by0, bx1, by1]: number[]) =>
          [by0!, bx0!, by1!, bx1!].map((v) => Math.round(v * 1000));
        return {
          mark: scale([x0 + w * 0.3, y0 + h * 0.3, x0 + w * 0.7, y0 + h * 0.6]),
          ground: scale([x0 + w * 0.2, y0 + h * 0.6, x0 + w * 0.8, y0 + h * 0.9]),
        };
      });
      // `SCRIPT_LOOKDEV_MARKINGS_COUNT`: that many markings, "patch", "patch 2", … on the same boxes.
      const count = Number(process.env["SCRIPT_LOOKDEV_MARKINGS_COUNT"] ?? 1);
      const named = Array.from({ length: count }, (_, i) => ({
        name: i === 0 ? "patch" : `patch ${i + 1}`,
        against: "lower body",
        boxes,
      }));
      return {
        text: JSON.stringify({ markings: named }),
        costUsd: 0.001,
      };
    }
    if (request.prompt.includes('"eyes"')) {
      const seen = process.env["SCRIPT_LOOKDEV_EYES"] ?? locateFace(request.images[0]!.bytes);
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
  marking(request) {
    // `SCRIPT_LOOKDEV_MARKING_MISSING`: the one marking, by name, judged missing.
    const lost = process.env["SCRIPT_LOOKDEV_MARKING_MISSING"];
    const choice =
      (lost !== undefined && request.prompt.includes(`"${lost}"`) ? "missing" : undefined) ??
      process.env["SCRIPT_LOOKDEV_MARKING"] ??
      (process.env["SCRIPT_LOOKDEV_MARKINGS"] === "vanished" ? "missing" : "kept");
    return {
      answer: { type: "choice", choice, probabilities: { [choice]: 0.9 } },
      costUsd: 0.00003,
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
