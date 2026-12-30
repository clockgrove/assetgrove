export default {
  image: () => {
    throw new Error("no image generation in identity CLI tests");
  },
  vision: (_request: unknown, index: number) => {
    const texts = process.env["IDENTITY_TEST_VISION"]?.split("|");
    if (!texts) throw new Error("no vision calls in identity CLI tests");
    return { text: texts[Math.min(index, texts.length - 1)] as string, costUsd: 0.0001 };
  },
  decide: () => {
    const score = 1;
    return { answer: { type: "score", score }, confidence: 0.62, costUsd: 0.00003 };
  },
};
