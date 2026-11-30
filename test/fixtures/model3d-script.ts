/**
 * A scripted 3D provider for tests and offline runs: every model, rig and clip call answers with a
 * synthetic rigged character (test/fixtures/glb.ts). `SCRIPT_3D_TRIANGLES` makes every candidate
 * that many triangles (to exceed a budget); `SCRIPT_3D_OPEN_LOOP=1` leaves the clip unclosed by the
 * provider (Assetgrove closes it); `SCRIPT_3D_EXTENTS="x y z"` sizes every model's box. The facing decision answers from `SCRIPT_3D_FACING` (default
 * "90", the +x the default route faces). The clip-map decision answers from `SCRIPT_3D_CLIP_MAP`, a
 * JSON object of requested family to `{ choice, probability }`; a family it does not list is none.
 */
import type { Script } from "../../src/gateway/scripted.ts";
import { syntheticCharacter } from "./glb.ts";
import { facing, referenceView } from "./scripted-views.ts";

const triangles = Number(process.env["SCRIPT_3D_TRIANGLES"] ?? 300);
const extents = process.env["SCRIPT_3D_EXTENTS"]?.split(" ").map(Number) as
  | [number, number, number]
  | undefined;

const script: Script = {
  referenceView,
  facing,
  clipMap(request) {
    const family = /Requested animation: "([^"]*)"/.exec(request.prompt)?.[1] ?? "";
    const map = JSON.parse(process.env["SCRIPT_3D_CLIP_MAP"] ?? "{}") as Record<
      string,
      { choice: string; probability?: number }
    >;
    const given = map[family];
    const choice = given?.choice ?? "none";
    return {
      answer: {
        type: "choice",
        choice,
        ...(given?.probability !== undefined && { probabilities: { [choice]: given.probability } }),
      },
      costUsd: 0.00003,
    };
  },
  image() {
    throw new Error("the 3D script makes no images");
  },
  vision() {
    throw new Error("the 3D script answers no vision calls");
  },
  decide(_request, index) {
    return {
      answer: { type: "score", score: index % 2 === 0 ? 3.6 : 2.2 },
      confidence: 0.7,
      costUsd: 0.00002,
    };
  },
  model(request, index) {
    return {
      handle: `model-${index}`,
      glb: syntheticCharacter({ triangles, ...(extents && { extents }) }),
      costUsd: 0.3,
      ...(request.seed !== undefined && { seed: request.seed }),
    };
  },
  rig(_request, index) {
    return {
      handle: `rig-${index}`,
      glb: syntheticCharacter({ triangles, joints: 3 }),
      costUsd: 0.25,
    };
  },
  animate(request, index) {
    return {
      handle: `clips-${index}`,
      glb: syntheticCharacter({
        triangles,
        joints: 3,
        clips: request.clips.map((clip) => ({
          name: clip,
          durationS: 1.5,
          loopClosed: process.env["SCRIPT_3D_OPEN_LOOP"] !== "1",
        })),
      }),
      costUsd: 0.1,
    };
  },
};

export default script;
