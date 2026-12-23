import { EstimateAboveCeilingError } from "../budget.ts";
import { InputError } from "../errors.ts";
import type { Voice } from "../make.ts";
import type { Route } from "../routes.ts";
import { speechForecastUsd, unsupported } from "../speech.ts";

/** Use the same bound at plan and reservation, including the developer's route ceiling. */
export function speechPrice(
  route: Route,
  transcript: string,
  voice: Voice,
  options: { delivery?: string; language?: string } = {},
): number {
  const gateway = route.speechGateway;
  const feature = gateway && unsupported({ gateway, model: route.model }, options);
  if (feature) throw new InputError(`the speech route does not support ${feature}`);
  const price =
    gateway &&
    speechForecastUsd({ gateway, model: route.model }, transcript, voice, route.estimatedCostUsd);
  if (price === undefined || price <= 0)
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
