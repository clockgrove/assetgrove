import assert from "node:assert/strict";
import { parseGlb } from "../../src/model3d/glb.ts";
import { rigChecks } from "./rig-checks.ts";
import { rigCharacter } from "../../src/model3d/rig/rig.ts";
import { loadRig } from "../../src/model3d/rig/template.ts";
import { normalize } from "../../src/model3d/scene.ts";
import { sampleProfile } from "../../src/testing/samples.ts";

export async function checkLoop(
  bytes: Uint8Array,
  template: string,
  body: { pitchDeg: number } | { yawDeg: number },
  scope: "limits" | "all" = "all",
) {
  const source = parseGlb(bytes);
  normalize(source, { sourceForward: "+z", forward: "+z", heightM: 0.45 });
  const keys = [
    { at: 0, pose: {} },
    { at: 0.5, pose: { body } },
  ];
  const model3d = {
    format: "glb" as const,
    units: "m" as const,
    budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
    rig: { template, kind: "quadruped" },
    motions: { pose: { loop: true, durationS: 1, keys } },
  };
  const rig = await loadRig({ ...sampleProfile(), model3d }, ".");
  const { reasons } =
    scope === "limits"
      ? rigChecks(source, rig, ["pose"], { onlyJointLimits: true })
      : await rigCharacter({ source, rig, yaw: 0, families: ["pose"], sizePx: 32 });
  const limits = reasons.find((r) => r.check === "joint-limits-pose");
  assert.equal(limits?.passed, true, limits?.reason);
  return reasons;
}
