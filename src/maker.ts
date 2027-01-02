import { readCallRoute, READING_ROLES, roleOf } from "./routes.ts";
import type { CallRecord } from "./types.ts";

/** Read both current provenance and partial records from library files. */
export function makerOf(calls: readonly unknown[], parameters?: unknown) {
  if (!Array.isArray(calls)) return undefined;
  const saved = parameters as { relight?: { selected?: unknown }; rerig?: unknown } | null;
  const selected = saved?.relight?.selected;
  let round = 0;
  let call: Partial<CallRecord> | undefined;
  for (const value of calls) {
    const record = value as Partial<CallRecord> | null;
    if (typeof record?.operation !== "string") continue;
    const role = roleOf(record.operation);
    if (role === undefined ? record.makesMedia !== true : READING_ROLES.has(role)) continue;
    // A local rig rebuild keeps the mesh and replaces the provider's rig and clips.
    if (saved?.rerig && (role === "rig3d" || role === "clips3d")) continue;
    // Round zero is the original still. Empty retries never reached review.
    if (record.output?.returned?.outputFormat === "none") continue;
    if (record.operation === "edit" && typeof selected === "number" && ++round !== selected)
      continue;
    call = record;
  }
  const route = readCallRoute(call);
  if (!route || typeof call?.route !== "string") return undefined;
  return {
    provider: route.provider,
    model: typeof call.model === "string" ? call.model : route.model,
    route: call.route,
    ...(typeof call.providerTerms === "string" && { providerTerms: call.providerTerms }),
  };
}
