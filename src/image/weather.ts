import { z } from "zod";
import { BudgetExceededError } from "../budget.ts";
import { missingCheck, pictureCheck, unanswered } from "../picture-check.ts";
import type { Caller } from "../calls.ts";
import type { Box, LoadedReference } from "../types.ts";
import type { Raster } from "./raster.ts";

export function restoreWords(source: Raster, edited: Raster, boxes: Box[]) {
  for (const { x, y, width, height } of boxes) {
    for (let row = y; row < y + height; row++) {
      const start = (row * source.width + x) * 4;
      edited.data.set(source.data.subarray(start, start + width * 4), start);
    }
  }
}

const question = `Compare image 1 (source) and image 2 (finished version) for switching between them in a game.
Check fixed landmarks against the frame edges. Has the whole scene shifted, however slightly, even 1% of its width?
List what moved, vanished or was added, including small objects and their locations.
Treat the sun becoming a moon, stars, rain, snow, wet ground, lit windows and lamps as light and weather. Ignore those and changes in brightness, colour and shadows when listing changes.
Does every painted word still read exactly the same? If there are no words in either picture, answer true.
Return only JSON: {"shifted":boolean,"changes":string[],"wordsMatch":boolean}. Use an empty array for no object changes.`;

const comparison = z.strictObject({
  shifted: z.boolean(),
  changes: z.array(z.string().trim().min(1)),
  wordsMatch: z.boolean(),
});

function readComparison(text: string) {
  try {
    const parsed = comparison.safeParse(
      JSON.parse(text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, "$1")),
    );
    return parsed.success ? parsed.data : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export function passesComparison(answer: z.infer<typeof comparison> | null) {
  return answer !== null && !answer.shifted && answer.wordsMatch && !answer.changes.length;
}

export async function compareWeather(
  caller: Caller,
  source: LoadedReference,
  version: LoadedReference,
) {
  let text: string;
  try {
    text = await pictureCheck(() =>
      caller.vision("compare", question, [source, version], {
        json: true,
        requireComplete: true,
        accept: (answer) => readComparison(answer) !== null,
      }),
    );
  } catch (error) {
    if (error instanceof BudgetExceededError) unanswered("layout", "vision", error.message);
    else missingCheck("layout", "vision", error);
    return null;
  }
  const result = readComparison(text);
  if (!result) unanswered("layout", "vision", "not compared");
  return result;
}
