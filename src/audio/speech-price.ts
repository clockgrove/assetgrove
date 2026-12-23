import { EstimateAboveCeilingError } from "../budget.ts";
import { InputError } from "../errors.ts";
import type { Voice } from "../make.ts";
import type { Route } from "../routes.ts";
import { speechForecastUsd } from "../speech.ts";

/** Use the same bound at plan and reservation, including the developer's route ceiling. */
export function speechPrice(route: Route, transcript: string, voice: Voice): number {
  const gateway = route.speechGateway;
  const price = gateway && speechForecastUsd({ gateway, model: route.model }, transcript, voice);
  if (price === undefined)
    throw new InputError("unsupported stock voice, settings or transcript length");
  if (price > route.estimatedCostUsd + 1e-9)
    throw new EstimateAboveCeilingError(
      `${route.provider}:speech:${route.model}`,
      "speech",
      price,
      route.estimatedCostUsd,
    );
  return price;
}
