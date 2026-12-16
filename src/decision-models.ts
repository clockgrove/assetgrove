/**
 * The gateway's decision models that take images (#871): models the gateway lists with type
 * `evaluation` (`GET /v1/models`, 2026-12-09), which answer a typed question (Score, Boolean or
 * Choice) with a probability per answer instead of writing text. A check that can be judged either
 * way (the set audit's style check) asks one a typed question when its route names one.
 */

/** What is known of a decision model's input. */
export interface DecisionModel {
  /**
   * The most images one call takes, where measured; absent when none was found. A call that would
   * send more is refused before any reservation.
   */
  maxImages?: number;
}

/** Perplexity Decisions refuses a ninth image: "supports at most 8 images in the shared state" (2026-12-09). */
const PERPLEXITY_DECISIONS: DecisionModel = { maxImages: 8 };

export const DECISION_MODELS: Readonly<Record<string, DecisionModel>> = {
  // Took 64 images in one call (2026-12-09); no limit found.
  "google/gemini-decision-1": {},
  // Took 64 images in one call and read the 64th; answered a 16 px image (2026-12-15,
  // bench/decision-models); no limit found.
  "google/gemini-decision-2": {},
  "perplexity/pplx-decider-v1.2": PERPLEXITY_DECISIONS,
  "perplexity/pplx-decider-v1.3": PERPLEXITY_DECISIONS,
  "perplexity/pplx-decider-flash-v1.2": PERPLEXITY_DECISIONS,
  "perplexity/pplx-decider-flash-v1.3": PERPLEXITY_DECISIONS,
};

/** The decision model a route's model is, or undefined for any other model. */
export function decisionModel(
  model: string,
  models: Readonly<Record<string, DecisionModel>> = DECISION_MODELS,
): DecisionModel | undefined {
  return Object.hasOwn(models, model) ? models[model] : undefined;
}
