/**
 * What each core default route costs before any key: its list price per unit, what that
 * price assumes, the reservation a call makes and the date the prices were listed, all read from
 * core's route table, the same prices `estimate` and every dry run forecast from. Makes no call
 * and reads no key or settings.
 */
import { languageImageSettings } from "./image-model.ts";
import { imagePricingForecastUsd } from "./image-output.ts";
import { CORE_ADAPTERS, type ProviderAdapter } from "./providers/adapter.ts";
import {
  routeName,
  AUDIO_OPERATION,
  imageCallEstimateUsd,
  tierForecast,
  LOOKDEV_OPERATION,
  LOOKDEV_REFERENCES,
  PRICES_LISTED_ON,
  roleOf,
  type Route,
  type Routes,
  TURNAROUND_OPERATION,
  TURNAROUND_SUBJECT_OPERATION,
  VIDEO_OPERATION,
} from "./routes.ts";
import { DEFAULT_TURNAROUND_CANDIDATES, planTurnaround } from "./turnaround.ts";

/** One default route's price. */
export interface RoutePrice {
  /** The operation the route serves (`routes.<route>` in the settings). */
  route: string;
  /** The core adapter whose default it is. */
  provider: string;
  model: string;
  /** What one unit is: `1024x1024 image`, `call`, `generation`, `clip`. */
  unit: string;
  /** The list price of one unit under `quality`, `size` and `references`, USD. */
  usd: number;
  /** The quality the route asks; null when it sets none. */
  quality: string | null;
  /** The size the route asks; null when it sets none. */
  size: string | null;
  /** The reference images `usd` assumes; null when the price does not depend on them. */
  references: number | null;
  /**
   * The reservation one call on the route makes: the worst case the estimates use, at the images
   * the operation's plan sends (the route's maximum unless the plan sends fewer), USD.
   */
  reservationUsd: number;
  /** The date (YYYY-MM-DD) the prices were listed. */
  listedOn: string;
  /** On a default operation that makes more than one call: the calls of one run at its default count. */
  callsPerRun?: number;
  /** Beside `callsPerRun`: the run's forecast total, USD. */
  runUsd?: number;
}

/**
 * The adapters whose defaults are priced: every core adapter but the test stand-in. A pack
 * adapter's routes are its own, outside core's route table, and are not listed.
 */
const PRICED = (adapter: ProviderAdapter) =>
  adapter.id !== "scripted" && Object.keys(adapter.defaultRoutes ?? {}).length > 0;

/**
 * The images an operation's plan forecasts each of its calls at, where that is fewer than the
 * route's maximum: a look-dev restyle sends its flat render and at most three references, on an
 * images-API route or Nano Banana 3.
 */
const PLANNED_IMAGES: Readonly<Record<string, number>> = {
  [LOOKDEV_OPERATION]: 1 + LOOKDEV_REFERENCES,
  "puppet-paint": 1,
};

const usd = (value: number) => Math.round(value * 1e6) / 1e6;

function qualityOf(route: Route): string | null {
  for (const options of Object.values(route.providerOptions ?? {})) {
    const quality = options?.["quality"];
    if (typeof quality === "string") return quality;
  }
  return null;
}

function unitOf(operation: string, route: Route): string {
  const role = roleOf(operation);
  if (role === "image" || role === "edit") return route.size ? `${route.size} image` : "image";
  if (route.perClip) return "clip";
  if (operation === AUDIO_OPERATION) return "generation";
  if (operation === VIDEO_OPERATION) return "clip";
  return "call";
}

/**
 * A Gemini image route's list price: its size tier's image price, without prompt, references
 * or thinking; an unsized route (an edit, at its input's ratio) is at 1K.
 */
function geminiImageUsd(route: Route): number {
  const model = route.imageModel!;
  const sent = languageImageSettings(route.model, model, route.size, route.providerOptions);
  const tier = "settings" in sent ? sent.settings.imageSize : undefined;
  const price = model.sizeTiers.find((t) => t.tier === (tier ?? "1K"));
  if (price === undefined) throw new Error(`no size tier price for ${route.model}`);
  return price.usd;
}

/** One route's price entry, without a run. */
export function routePrice(operation: string, provider: string, route: Route): RoutePrice {
  const quality = qualityOf(route);
  const size = route.size ?? null;
  const listedOn = PRICES_LISTED_ON[route.model];
  if (listedOn === undefined)
    throw new Error(
      `no price date for the default route ${routeName(provider, operation, route.model)}`,
    );
  const pricing = route.imagePricing;
  const planned =
    pricing === undefined && !tierForecast(route) ? undefined : PLANNED_IMAGES[operation];
  const references =
    pricing !== undefined
      ? Math.min(planned ?? 0, pricing.maxReferences)
      : route.imageModel !== undefined
        ? 0
        : null;
  return {
    route: operation,
    provider,
    model: route.model,
    unit: unitOf(operation, route),
    usd: usd(
      pricing !== undefined
        ? imagePricingForecastUsd(pricing, {
            promptBytes: 0,
            references: references ?? 0,
            ...(size !== null && { size }),
            ...(quality !== null && { quality }),
          })
        : route.imageModel !== undefined
          ? geminiImageUsd(route)
          : route.estimatedCostUsd,
    ),
    quality,
    size,
    references,
    // What the operation's plan forecasts, and a call with as many images reserves at most.
    reservationUsd:
      planned === undefined ? route.estimatedCostUsd : usd(imageCallEstimateUsd(route, planned)),
    listedOn,
  };
}

/**
 * Every default route of each core adapter that has one, by adapter then operation, with a
 * turnaround's calls and total at `DEFAULT_TURNAROUND_CANDIDATES`.
 */
export function defaultRoutePrices(): RoutePrice[] {
  const prices: RoutePrice[] = [];
  for (const adapter of CORE_ADAPTERS.filter(PRICED)) {
    const routes = adapter.defaultRoutes ?? {};
    for (const [operation, route] of Object.entries(routes)) {
      const price = routePrice(operation, adapter.id, route);
      if (
        operation === TURNAROUND_OPERATION &&
        routes[TURNAROUND_SUBJECT_OPERATION] &&
        routes.vision
      ) {
        // planTurnaround reads only the three planned operations, which `routes` holds.
        const calls = planTurnaround(routes as Routes, DEFAULT_TURNAROUND_CANDIDATES);
        price.callsPerRun = calls.length;
        price.runUsd = usd(calls.reduce((sum, c) => sum + c.estimatedCostUsd, 0));
      }
      if (route.smallMesh)
        prices.push(routePrice(operation, adapter.id, { ...route, model: route.smallMesh.model }));
      prices.push(price);
    }
  }
  return prices;
}

const cell = (value: string | number | null | undefined) =>
  value === null || value === undefined ? "" : String(value);

/** The settings reference's price table (docs/settings.md), as markdown. */
export function renderPriceTable(prices: readonly RoutePrice[] = defaultRoutePrices()): string {
  const header = [
    "Route",
    "Provider",
    "Model",
    "Unit",
    "USD",
    "Quality",
    "Size",
    "References",
    "Reservation",
    "Calls per run",
    "Run USD",
    "Listed on",
  ];
  const rows = prices.map((p) => [
    `\`${p.route}\``,
    `\`${p.provider}\``,
    `\`${p.model}\``,
    p.unit,
    cell(p.usd),
    cell(p.quality),
    cell(p.size),
    cell(p.references),
    cell(p.reservationUsd),
    cell(p.callsPerRun),
    cell(p.runUsd),
    p.listedOn,
  ]);
  const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
  return [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n");
}
