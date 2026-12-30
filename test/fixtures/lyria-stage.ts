import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import type { AudioRequest } from "../../src/gateway/provider.ts";
import { CORE_REGISTRY } from "../../src/extensions/registry.ts";
import { planStage, stage } from "../../src/loop.ts";
import { defaultRoutes, OPENROUTER_MODEL_ROUTES } from "../../src/routes.ts";
import type { AssetSpec } from "../../src/types.ts";
import { LOUDNESS } from "./audio-project.ts";
import tone, { sampleRate } from "./long-tone.ts";
import type { World } from "./synthetic.ts";

// Exercise the actual planner, model input loading, mastering and QA. Only
// the model response is scripted. A delta simulates a long or short take.
export async function lyriaStage(
  world: World,
  spec: AssetSpec,
  requests: AudioRequest[],
  delta = 0,
) {
  const provider = new ScriptedProvider({
    ...tone,
    audio(request) {
      requests.push(request);
      return { ...tone.audio({ ...request, durationS: request.durationS! + delta }), costUsd: 0.1 };
    },
  });
  const options = {
    spec,
    specDir: world.dir,
    bible: world.bible,
    bibleDir: world.bibleDir,
    profile: { ...world.profile, audio: { loudness: LOUDNESS, sampleRate } },
    provider,
    providerName: "scripted",
    routes: { ...defaultRoutes, audio: OPENROUTER_MODEL_ROUTES["google/lyria-4"]! },
    generators: [...CORE_REGISTRY.kinds],
    runsDir: world.runsDir,
    candidates: 1,
  };
  planStage(options);
  return (await stage(options)).run;
}
