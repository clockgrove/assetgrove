import { readFileSync } from "node:fs";
import type { Script } from "../../../src/gateway/scripted.ts";
import script from "../model3d-quadruped-script.ts";

export default {
  ...script,
  model() {
    return {
      handle: "dense",
      glb: readFileSync(new URL("./model.glb", import.meta.url)),
      costUsd: 0.3,
    };
  },
} satisfies Script;
