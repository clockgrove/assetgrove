import { createHash } from "node:crypto";

/**
 * A provider script module for `--provider-script` that answers identity decisions. The scores
 * (rubric levels 0..4) come from IDENTITY_TEST_SCORES_BY_CANDIDATE when it is set: a JSON object
 * from the sha256 of the candidate image the model is shown (the decision's first image) to its
 * score, so cases scored concurrently each get their own (`candidateScores` in
 * test/release/identity-cli.test.ts). Otherwise from IDENTITY_TEST_SCORES, one per call in call
 * order, comma separated, for a single call or equal scores; default 1. Vision calls
 * (identity-cast and identity-check) answer from IDENTITY_TEST_VISION: texts separated by "|", one
 * per call, the last repeating; they throw when it is unset.
 */
export default {
  image: () => {
    throw new Error("no image generation in identity CLI tests");
  },
  vision: (_request: unknown, index: number) => {
    const texts = process.env["IDENTITY_TEST_VISION"]?.split("|");
    if (!texts) throw new Error("no vision calls in identity CLI tests");
    return { text: texts[Math.min(index, texts.length - 1)] as string, costUsd: 0.0001 };
  },
  decide: (request: { images: Array<{ bytes: Uint8Array }> }, index: number) => {
    const byCandidate = process.env["IDENTITY_TEST_SCORES_BY_CANDIDATE"];
    let score: number;
    if (byCandidate) {
      const sha = createHash("sha256")
        .update(request.images[0]?.bytes ?? new Uint8Array())
        .digest("hex");
      const found = (JSON.parse(byCandidate) as Record<string, number>)[sha];
      if (found === undefined) throw new Error(`no scripted score for candidate ${sha}`);
      score = found;
    } else score = Number(process.env["IDENTITY_TEST_SCORES"]?.split(",")[index] ?? 1);
    return { answer: { type: "score", score }, confidence: 0.62, costUsd: 0.00003 };
  },
};
