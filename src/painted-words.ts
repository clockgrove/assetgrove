import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { diffArrays } from "diff";
import { flatten } from "./full-frame.ts";
import type { Raster } from "./image/raster.ts";
import type { Reason } from "./types.ts";

export const WORD_CHECK = "painted-words";

async function readWords(image: Raster) {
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
    engine.loadImage(flatten(image).frame);
    return engine.getTextBoxes("word");
  } finally {
    engine.destroy();
  }
}

export async function checkPaintedWords(image: Raster, expected: string[]): Promise<Reason> {
  const base = { check: WORD_CHECK, source: "deterministic" as const };
  const boxes = await readWords(image).catch(() => []);
  const read = boxes.map((b) => b.text.trim());
  if (!read.length || boxes.some((b, i) => !read[i] || !(b.confidence >= 0.8))) {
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
      extra.push(...change.value);
    } else if (change.removed) {
      const next = changes[i + 1];
      for (const word of change.value) {
        const replacement = next?.added ? next.value.shift() : undefined;
        if (replacement === undefined) missing.push(word);
        else misspelt.push({ expected: word, read: replacement });
      }
    }
  }
  const passed = !(missing.length || extra.length || misspelt.length);
  const details = { missing, misspelt, extra };
  const reason = [
    `Read ${JSON.stringify(read)}`,
    ...Object.entries(details)
      .filter(([, values]) => values.length)
      .map(([key, values]) => `${key} ${JSON.stringify(values)}`),
  ].join(", ");
  return {
    ...base,
    passed,
    reason,
    words: { status: passed ? "match" : "mismatch", read, ...details },
  };
}
