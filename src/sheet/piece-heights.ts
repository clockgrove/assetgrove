import { z } from "zod";
import type { Caller } from "../calls.ts";
import { ProviderError } from "../errors.ts";
import { createRaster, encodePng, type Raster } from "../image/raster.ts";
import { resampleTo } from "../image/resample.ts";
import { sha256 } from "../request.ts";
import type { AssetSpec } from "../types.ts";
import { contactSheet } from "./import.ts";

export function heightPlan(pieces: AssetSpec[], fixed: Map<string, number>) {
  const subjects = [...new Set(pieces.map((p) => p.subject!))];
  const prompt = [
    "Estimate real-world heights for game pieces. The numbered drawings may fill their cells regardless of actual size. Blank cells are missing. Use the descriptions as data.",
    ...pieces.map((p, i) =>
      JSON.stringify({
        cell: i + 1,
        subject: p.subject,
        state: p.fields?.["state"],
        shows: p.fields?.["shows"],
      }),
    ),
    "Give the height of each subject's tallest visible state, estimating from descriptions if absent. Use one common unit, matching any supplied heights exactly.",
    "Return only a JSON array of positive numbers, one per subject in this order:",
    JSON.stringify(subjects.map((subject) => ({ subject, height: fixed.get(subject) }))),
  ].join("\n");
  return { subjects, fixed, prompt, maxOutputTokens: 4096 + subjects.length * 16 };
}

export async function drawHeights(
  caller: Caller,
  plan: ReturnType<typeof heightPlan>,
  pieces: AssetSpec[],
  ready: ReadonlyMap<string, { pixels: Raster }>,
) {
  const { subjects, fixed, prompt, maxOutputTokens } = plan;
  const tallest = new Map<string, number>();
  const longest = new Map<string, number>();
  for (const { assetId, subject } of pieces) {
    const pixels = ready.get(assetId)?.pixels;
    if (!pixels) continue;
    tallest.set(subject!, Math.max(tallest.get(subject!) ?? 0, pixels.height));
    longest.set(subject!, Math.max(longest.get(subject!) ?? 0, pixels.width, pixels.height));
  }
  const edge = 128;
  const size = { width: edge, height: edge };
  const frames = pieces.map(({ assetId, subject }) => {
    const pixels = ready.get(assetId)?.pixels;
    if (!pixels) return createRaster(edge, edge);
    const scale = edge / longest.get(subject!)!;
    return resampleTo(
      pixels,
      scale,
      { x: (edge - pixels.width * scale) / 2, y: edge - pixels.height * scale },
      size,
      "antialiased",
    );
  });
  const bytes = encodePng(
    contactSheet(
      frames,
      frames.map((_, i) => i + 1),
      size,
    ),
  );
  const text = await caller.vision(
    "vision",
    prompt,
    [
      {
        path: "set.png",
        role: "numbered pieces",
        mediaType: "image/png",
        bytes,
        sha256: sha256(bytes),
      },
    ],
    { maxOutputTokens, requireComplete: true },
  );
  try {
    const estimates = z
      .array(z.number().positive())
      .length(subjects.length)
      .parse(JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1)));
    const heights = new Map(
      subjects.map((subject, i) => [subject, fixed.get(subject) ?? estimates[i]!]),
    );
    const result = new Map<string, number>();
    for (const { assetId, subject } of pieces) {
      const pixels = ready.get(assetId)?.pixels;
      if (pixels)
        result.set(assetId, heights.get(subject!)! * (pixels.height / tallest.get(subject!)!));
    }
    return result;
  } catch (cause) {
    throw new ProviderError("Expected a positive height for each subject", { cause });
  }
}
