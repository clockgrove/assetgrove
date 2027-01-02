import { readCallRoute, READING_ROLES, roleOf } from "./routes.ts";
import type { CallRecord } from "./types.ts";

/** Read both current provenance and partial records from library files. */
export function makerOf(calls: readonly unknown[]) {
  if (!Array.isArray(calls)) return undefined;
  const call = calls.findLast((value: unknown) => {
    const record = value as Partial<CallRecord> | null;
    if (typeof record?.operation !== "string") return false;
    const role = roleOf(record.operation);
    return role === undefined ? record.makesMedia === true : !READING_ROLES.has(role);
  }) as Partial<CallRecord> | undefined;
  const route = readCallRoute(call);
  if (!route || typeof call?.route !== "string") return undefined;
  return {
    provider: route.provider,
    model: typeof call.model === "string" ? call.model : route.model,
    route: call.route,
    ...(typeof call.providerTerms === "string" && { providerTerms: call.providerTerms }),
  };
}
