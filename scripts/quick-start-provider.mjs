// The provider script the timed quick start (scripts/quick-start.ts) runs plan and apply with, in
// place of a real provider: a synthetic image from the installed core's test kit and a vision
// answer that both the prompt compiler and QA accept. It reaches no host. Each call's time is
// appended to $ASSETGROVE_QUICK_START_CALLS, so the run can report the share spent waiting on the
// provider.
import { appendFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { samplePng } from "@clockgrove/assetgrove/testing";

const log = process.env.ASSETGROVE_QUICK_START_CALLS;

/** Runs one call, logging its kind and duration in milliseconds. */
function timed(kind, answer) {
  const start = performance.now();
  try {
    return answer();
  } finally {
    if (log) appendFileSync(log, `${JSON.stringify({ kind, ms: performance.now() - start })}\n`);
  }
}

const CHECKS = ["transparency", "frame-count", "identity", "perspective", "style"];

export default {
  image: () =>
    timed("image", () => ({ images: [{ mediaType: "image/png", bytes: samplePng(96) }] })),
  vision: () =>
    timed("vision", () => ({
      text: JSON.stringify({
        prompt: "A small fern in a clay pot, soft storybook shading, clean outline.",
        negativePrompt: "No text, no photographic textures.",
        violations: [],
        clamps: [],
        styleScore: 1,
        passed: true,
        reason: "scripted",
        contents: { missing: [], forbidden: [], copied: [], differences: [] },
        checks: CHECKS.map((check) => ({ check, passed: true, reason: "scripted" })),
      }),
    })),
};
