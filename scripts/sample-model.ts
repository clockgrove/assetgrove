/**
 * The image model a sample or bench script samples on (#864), so one script runs two arms on the
 * same subjects: `--model <id>` on its command line, else each operation's default route. A model
 * other than an operation's default is routed as a developer's `routes.<operation>` setting would
 * route it (`resolveRoute`), on the gateway: a Gemini image model takes its own limits, estimate,
 * grant and terms, keeps the default's `size` and `styleReferences`, and takes no seed, so a call
 * on it sends none (`Caller.image`).
 */
import { gatewayAdapter } from "../src/providers/adapter.ts";
import { defaultRoutes, resolveRoute } from "../src/routes.ts";
import type { Route, Routes } from "../src/routes.ts";
import type { Settings } from "../src/settings.ts";

/** `--model <id>` taken out of `argv`, and the arguments left. */
export function takeModel(argv: readonly string[]): { model?: string; args: string[] } {
  const i = argv.indexOf("--model");
  if (i < 0) return { args: [...argv] };
  const model = argv[i + 1];
  if (model === undefined || model.startsWith("--")) {
    console.error("--model needs a model id, such as google/gemini-nano-banana-3");
    process.exit(2);
  }
  return { model, args: [...argv.slice(0, i), ...argv.slice(i + 2)] };
}

/** The settings routes that move each of `operations` to `model`; none for one already on it. */
export function armSettings(
  model: string | undefined,
  operations: readonly string[],
  base: Routes = defaultRoutes,
  provider = "vercel-ai-gateway",
): Settings["routes"] {
  const routes: Settings["routes"] = {};
  if (model === undefined) return routes;
  for (const op of operations) {
    const from = base[op] as Route;
    if (from.model === model) continue;
    routes[op] = {
      provider,
      model,
      ...(from.size !== undefined && { size: from.size }),
      ...(from.styleReferences !== undefined && { styleReferences: from.styleReferences }),
    };
  }
  return routes;
}

/**
 * `base` with each of `operations` on `model`, resolved as settings would resolve it; `base` alone
 * without a model. A model the gateway does not know and that sets no estimate is refused here,
 * before any reservation.
 */
export function armRoutes(
  model: string | undefined,
  operations: readonly string[],
  base: Routes = defaultRoutes,
): Routes {
  const routes = armSettings(model, operations, base);
  const providers = [{ id: "vercel-ai-gateway", adapter: gatewayAdapter }];
  const out: Routes = { ...base };
  for (const op of Object.keys(routes))
    out[op] = resolveRoute({ roles: {}, routes }, op, providers);
  return out;
}

/** A file or directory name's suffix for an arm: none for the defaults, else `-<model as a slug>`. */
export const armSuffix = (model: string | undefined) =>
  model === undefined ? "" : `-${model.replace(/\W+/g, "-")}`;

/** `--decider <id>` taken out of `argv`: the decision model a labelled set's measure judges on. */
export function takeDecider(argv: readonly string[]): { decider?: string; args: string[] } {
  const i = argv.indexOf("--decider");
  if (i < 0) return { args: [...argv] };
  const decider = argv[i + 1];
  if (decider === undefined || decider.startsWith("--")) {
    console.error("--decider needs a decision model id, such as google/gemini-decision-2");
    process.exit(2);
  }
  return { decider, args: [...argv.slice(0, i), ...argv.slice(i + 2)] };
}

/**
 * `base` with `operation` on the gateway decision model `decider`, at the default route's estimate;
 * `base` alone without one. A measure writes no asset, so the route carries no grant.
 */
export function deciderRoutes(
  decider: string | undefined,
  operation: string,
  base: Routes = defaultRoutes,
): Routes {
  if (decider === undefined) return base;
  const from = base[operation] as Route;
  return {
    ...base,
    [operation]: {
      ...(from.provider !== undefined && { provider: from.provider }),
      model: decider,
      estimatedCostUsd: from.estimatedCostUsd,
    },
  };
}
