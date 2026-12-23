import { diffArrays } from "diff";
import { z } from "zod";
import { InputError } from "./errors.ts";
import { flatten } from "./full-frame.ts";
import { encodeReferencePng } from "./image/raster.ts";
import type { Raster } from "./image/raster.ts";
import { canonicalModel } from "./make-gateway.ts";
import { sha256 } from "./request.ts";
import type { Routes } from "./routes.ts";
import type { Caller } from "./calls.ts";
import type { AssetSpec, Reason } from "./types.ts";

export const WORD_CHECK = "painted-words";

/** The reader is never told which words were asked for, so it cannot agree with the request. */
const PROMPT = `Transcribe all lettering painted in this picture, in reading order. Copy each word exactly as painted, letter by letter, with its case and punctuation. Words may be misspelt on purpose: never correct them. Return only JSON: {"words":[{"letters":["A","B"],"word":"AB"}]}. Return {"words":[]} when there is no lettering.`;

/** A word whose letters disagree with its spelling was corrected or guessed. */
const answerSchema = z.object({
  words: z.array(
    z
      .object({ letters: z.array(z.string()), word: z.string().regex(/^\S+$/u) })
      .refine(({ letters, word }) => letters.join("") === word),
  ),
});

/** The words read, or undefined when the answer is not a complete, consistent reading. */
function parseReading(answer: string): string[] | undefined {
  const json = answer.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, "$1");
  try {
    return answerSchema.parse(JSON.parse(json)).words.map(({ word }) => word);
  } catch {
    return undefined;
  }
}

/** Refuses, before any spend, a painter that would read its own lettering. */
export function requireSeparateReader(spec: AssetSpec, routes: Routes, painter: string): void {
  const paints = routes[painter]?.model;
  const reads = routes["vision"]?.model;
  if (!spec.paintedWords || !paints || !reads || canonicalModel(paints) !== canonicalModel(reads))
    return;
  throw new InputError(
    `paintedWords needs another model to read the picture than the one that paints it: routes.${painter} and routes.vision are both ${reads}`,
  );
}

/** Reads the delivered picture, over white, with the `vision` route and compares it to `expected`. */
export async function checkPaintedWords(
  call: Pick<Caller, "vision">,
  image: Raster,
  expected: string[],
): Promise<Reason> {
  const base = { check: WORD_CHECK, source: "vision" as const };
  const bytes = encodeReferencePng(flatten(image).frame);
  const picture = {
    role: "candidate",
    path: "(candidate)",
    mediaType: "image/png",
    bytes,
    sha256: sha256(bytes),
  };
  const read = parseReading(await call.vision("vision", PROMPT, [picture]));
  if (read === undefined || read.length === 0) {
    return {
      ...base,
      passed: false,
      reason: `Unreadable lettering. Expected ${JSON.stringify(expected)}, ${read ? "no words were read" : "the reading was incomplete or inconsistent"}`,
      words: { status: "unreadable", read: [] },
    };
  }
  // Align unchanged runs first so a missing word doesn't shift every later comparison.
  const changes = diffArrays(expected, read);
  const exact = !changes.some((c) => c.added || c.removed);
  const missing: string[] = [];
  const extra: string[] = [];
  const misspelt: { expected: string; read: string }[] = [];
  for (const [i, change] of changes.entries()) {
    if (change.added) {
      const prev = changes[i - 1];
      extra.push(...change.value.slice(prev?.removed ? prev.value.length : 0));
    } else if (change.removed) {
      const next = changes[i + 1];
      for (const [j, word] of change.value.entries()) {
        const replacement = next?.added ? next.value[j] : undefined;
        if (replacement === undefined) missing.push(word);
        else misspelt.push({ expected: word, read: replacement });
      }
    }
  }
  const details = { missing, misspelt, extra };
  const reason = [
    `Read ${JSON.stringify(read)}`,
    ...missing.map((word) => `missing ${JSON.stringify(word)}`),
    ...misspelt.map(
      (pair) => `misspelt ${JSON.stringify(pair.expected)} as ${JSON.stringify(pair.read)}`,
    ),
    ...extra.map((word) => `extra ${JSON.stringify(word)}`),
  ].join(", ");
  return {
    ...base,
    passed: exact,
    reason,
    words: { status: exact ? "match" : "mismatch", read, ...details },
  };
}
