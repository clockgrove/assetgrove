/**
 * The image routes before #991, gpt-image-2 (`still`, `sheet`) and Flux Kontext Pro (`edit`), to
 * which the suite's caps, limits and pinned requests were sized; default-nb3.test.ts covers today's.
 */
import { GATEWAY_MODEL_ROUTES, defaultRoutes, imageCallEstimateUsd } from "../../src/routes.ts";
import type { Route, Routes } from "../../src/routes.ts";

const [gpt, flux] = ["openai/gpt-image-2", "bfl/flux-kontext-pro"].map(
  (m) => GATEWAY_MODEL_ROUTES[m]!,
);
const sheet: Route = { ...gpt!, size: "1536x1024" };
const usd = imageCallEstimateUsd(sheet, 16);

/** `defaultRoutes` with `still`, `sheet` and `edit` on the routes before #991. */
export const oldRoutes: Routes = {
  ...defaultRoutes,
  still: gpt!,
  sheet: { ...sheet, estimatedCostUsd: usd },
  edit: flux!,
};

/** The same routes as settings entries on the scripted stand-in. */
export const FORMER_IMAGE_ROUTES = {
  still: { provider: "scripted", model: "openai/gpt-image-2" },
  sheet: { provider: "scripted", model: "openai/gpt-image-2", size: "1536x1024" },
  edit: { provider: "scripted", model: "bfl/flux-kontext-pro" },
};
