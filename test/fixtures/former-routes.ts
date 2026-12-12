/**
 * The image routes before #991, gpt-image-2 (`still`, `sheet`) and Flux Kontext Pro (`edit`), and
 * before #1020, gpt-image-2 (`lookdev`, `turnaround`), to which the suite's caps, limits and pinned
 * requests were sized; default-nb3.test.ts covers today's.
 */
import { GATEWAY_MODEL_ROUTES, defaultRoutes, imageCallEstimateUsd } from "../../src/routes.ts";
import type { Route, Routes } from "../../src/routes.ts";

const [gpt, flux] = ["openai/gpt-image-2", "bfl/flux-kontext-pro"].map(
  (m) => GATEWAY_MODEL_ROUTES[m]!,
);
const sheet: Route = { ...gpt!, size: "1536x1024" };
const usd = imageCallEstimateUsd(sheet, 16);

/** `defaultRoutes` with `still`, `sheet`, `edit`, `lookdev` and `turnaround` on the routes before. */
export const oldRoutes: Routes = {
  ...defaultRoutes,
  still: gpt!,
  sheet: { ...sheet, estimatedCostUsd: usd },
  edit: flux!,
  lookdev: gpt!,
  turnaround: gpt!,
};

/** The same routes as settings entries on the scripted stand-in. */
export const FORMER_IMAGE_ROUTES = {
  still: { provider: "scripted", model: "openai/gpt-image-2" },
  sheet: { provider: "scripted", model: "openai/gpt-image-2", size: "1536x1024" },
  edit: { provider: "scripted", model: "bfl/flux-kontext-pro" },
  lookdev: { provider: "scripted", model: "openai/gpt-image-2" },
  turnaround: { provider: "scripted", model: "openai/gpt-image-2" },
};
