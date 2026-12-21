import type { Script } from "../../src/gateway/scripted.ts";
import script from "./model3d-quadruped-script.ts";
import { syntheticQuadruped } from "./quadruped.ts";

export default {
  ...script,
  model() {
    return {
      handle: "thick",
      glb: syntheticQuadruped({ thickTorso: true, facing: "+x" }),
      costUsd: 0.3,
    };
  },
} satisfies Script;
