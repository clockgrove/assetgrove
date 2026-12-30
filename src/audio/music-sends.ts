import { AUDIO_OPERATION } from "../routes.ts";
import type { PlanJob } from "../runs/plan.ts";
import { routesFor } from "../style-references.ts";
import type { AssetSpec } from "../types.ts";

/** The track a music request sends: the one it edits, or the one that guides it. */
export function musicSends(spec: { value: AssetSpec; dir: string }, jobs: readonly PlanJob[]) {
  if (spec.value.kind !== "music") return [];
  const { edit, reference } = spec.value as AssetSpec & {
    edit?: { parent?: string };
    reference?: string;
  };
  const path = edit?.parent ?? reference;
  return path === undefined
    ? []
    : [{ path, baseDir: spec.dir, ...routesFor(jobs, [AUDIO_OPERATION]) }];
}
