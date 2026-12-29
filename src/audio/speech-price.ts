import { EstimateAboveCeilingError } from "../budget.ts";
import { InputError } from "../errors.ts";
import type { Voice } from "../make.ts";
import { routeName } from "../routes.ts";
import type { Route } from "../routes.ts";
import { speechForecastUsd, unsupported, voiceMessage } from "../speech.ts";

/** Use the same bound at plan and reservation, including the developer's route ceiling. */
export function speechPrice(
  route: Route,
  transcript: string,
  voice: Voice,
  options: { delivery?: string; language?: string } = {},
): number {
  const gateway = route.speechGateway;
  if (gateway === "codex-sound") {
    if (
      !transcript.trim() ||
      transcript.length > 4096 ||
      !voice.id.trim() ||
      voice.id.length > 256 ||
      voice.settings.speed !== 1
    )
      throw new InputError(
        "Sound requires a catalogue voice at normal speed and 1–4096 characters",
      );
    return 0;
  }
  const feature = gateway && unsupported({ gateway, model: route.model }, options);
  if (feature) throw new InputError(`the speech route does not support ${feature}`);
  const price =
    gateway &&
    speechForecastUsd({ gateway, model: route.model }, transcript, voice, route.estimatedCostUsd);
  if (price === undefined || price <= 0)
    throw new InputError(
      `Unsupported stock voice, settings or transcript length. ${gateway ? voiceMessage(gateway, route.model) : ""}`,
    );
  if (price > route.estimatedCostUsd + 1e-9)
    throw new EstimateAboveCeilingError(
      routeName(route.provider, "speech", route.model),
      "speech",
      price,
      route.estimatedCostUsd,
    );
  return price;
}
