import { test } from "node:test";
import { checkLoop } from "../fixtures/rig-loop.ts";
import { syntheticQuadruped } from "../fixtures/quadruped.ts";

test("pitch on a thick digitigrade keeps stance ankles within the shipped limits", async () => {
  await checkLoop(
    syntheticQuadruped({ digitigrade: true, thickTorso: true }),
    "assetgrove:quadruped-digitigrade",
    { pitchDeg: 20 },
    "limits",
  );
});
