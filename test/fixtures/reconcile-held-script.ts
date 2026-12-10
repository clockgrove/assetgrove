/** The passing script, paid and reconciled by per-call lookup, each lookup held (overlap.ts). */
import { hold } from "./overlap.ts";
import base from "./script.ts";

type Args<K extends "image" | "vision"> = Parameters<(typeof base)[K]>;
export const costOf = (id: string) =>
  id.startsWith("scripted-image-") ? 0.05 : id.startsWith("scripted-vision-") ? 0.02 : 0;
export default {
  ...base,
  paid: true,
  reconcile: "lookup" as const,
  callCost: hold(costOf),
  image: (...a: Args<"image">) => ({ ...base.image(...a), costUsd: 0.05 }),
  vision: (...a: Args<"vision">) => ({ ...base.vision(...a), costUsd: 0.02 }),
};
