/// <reference path="./tesseract-wasm.d.ts" />

import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { diffArrays } from "diff";
import { flatten } from "./full-frame.ts";
import { sizedTo } from "./image/raster.ts";
import type { Raster } from "./image/raster.ts";
import type { Reason } from "./types.ts";

export const WORD_CHECK = "painted-words";

type Box = { text: string; confidence: number };

function matches(words: Box[], expected: string[]): boolean {
  return words.length === expected.length && words.every((b, i) => b.text.trim() === expected[i]);
}

function confident(boxes: Box[]): boolean {
  return boxes.length > 0 && boxes.every((b) => b.text.trim() && b.confidence >= 0.8);
}

function clearMatch(boxes: Box[]): boolean {
  return confident(boxes) && boxes.reduce((sum, b) => sum + b.confidence, 0) / boxes.length >= 0.96;
}

async function readWords(image: Raster, expected: string[]) {
  const { createOCREngine } = await import("tesseract-wasm");
  const wasmBinary = await readFile(
    new URL("tesseract-core.wasm", import.meta.resolve("tesseract-wasm")),
  );
  const model = await readFile(
    new URL(import.meta.resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz")),
  );
  // A fresh engine keeps one candidate's recognition independent of previous images.
  const engine = await createOCREngine({ wasmBinary });
  try {
    engine.loadModel(gunzipSync(model));
    engine.setVariable("user_defined_dpi", "300");
    const { frame } = flatten(image);
    engine.loadImage(frame);
    const boxes = engine.getTextBoxes("word");
    // A moderate score can diagnose a mismatch, but never clear a candidate.
    // Recheck a borderline match once at larger type, within a 4 MP working image.
    if (confident(boxes) && matches(boxes, expected) && !clearMatch(boxes)) {
      const width = Math.ceil(frame.width * 1.5);
      const height = Math.ceil(frame.height * 1.5);
      if (width * height <= 4_000_000) {
        engine.loadImage(sizedTo(frame, { width, height }));
        const second = engine.getTextBoxes("word");
        if (matches(second, expected) && clearMatch(second)) return second;
      }
    }
    return boxes;
  } finally {
    engine.destroy();
  }
}

export async function checkPaintedWords(image: Raster, expected: string[]): Promise<Reason> {
  const base = { check: WORD_CHECK, source: "deterministic" as const };
  const boxes = await readWords(image, expected).catch(() => []);
  const read = boxes.map((b) => b.text.trim());
  const exact = matches(boxes, expected);
  if (!confident(boxes) || (exact && !clearMatch(boxes))) {
    return {
      ...base,
      passed: false,
      reason: `Unreadable lettering. Expected ${JSON.stringify(expected)}, tentative reading ${JSON.stringify(read)}`,
      words: { status: "unreadable", read },
    };
  }
  // Align unchanged runs first so a missing word doesn't shift every later comparison.
  const changes = diffArrays(expected, read);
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
