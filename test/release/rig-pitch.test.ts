import { test } from "node:test";
import { checkLoop } from "../fixtures/rig-loop.ts";
import { syntheticQuadruped } from "../fixtures/quadruped.ts";

test("pitch on a thick digitigrade keeps stance ankles within the shipped limits", async () => {
  const mesh = syntheticQuadruped({ digitigrade: true, thickTorso: true });
  await checkLoop(mesh, "assetgrove:quadruped-digitigrade", { pitchDeg: 20 });
});
