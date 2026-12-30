import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import type { TestContext } from "node:test";
import { classify } from "../../src/commands/result.ts";
import { EXIT } from "../../src/errors.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import type { AudioRequest } from "../../src/gateway/provider.ts";
import { CORE_REGISTRY } from "../../src/extensions/registry.ts";
import { planStage, stage } from "../../src/loop.ts";
import { defaultRoutes, OPENROUTER_MODEL_ROUTES } from "../../src/routes.ts";
import type { AssetSpec } from "../../src/types.ts";
import { LOUDNESS } from "./audio-project.ts";
import tone, { sampleRate } from "./long-tone.ts";
import { syntheticWorld, syntheticProfile, type World } from "./synthetic.ts";

export function audioProfile() {
  return syntheticProfile({
    audio: { loudness: LOUDNESS, sampleRate },
    layout: {
      media: "assets/{{spec.assetId}}.{{output.extension}}",
      manifest: "manifests/{{spec.assetId}}.json",
    },
    manifest: {
      assetId: "{{spec.assetId}}",
      contentHash: "{{output.sha256}}",
      review: { status: "pending" },
    },
  });
}

export function invalidAudioInput(check?: (message: string) => void) {
  return (error: unknown) => {
    const failure = classify(error);
    assert.deepEqual([EXIT[failure.code], failure.code], [2, "invalid_input"], failure.message);
    check?.(failure.message);
    return true;
  };
}

export async function audioStageOptions(
  t: TestContext,
  spec: AssetSpec,
  provider: ScriptedProvider,
) {
  const world = await syntheticWorld();
  t.after(() => rm(world.dir, { recursive: true, force: true }));
  return {
    spec,
    specDir: world.dir,
    bible: world.bible,
    bibleDir: world.bibleDir,
    profile: audioProfile(),
    provider,
    routes: defaultRoutes,
    generators: [...CORE_REGISTRY.kinds],
    runsDir: world.runsDir,
  };
}

// Exercise the actual planner, model input loading, mastering and QA. Only
// the model response is scripted. A delta simulates a long or short take.
export async function lyriaStage(
  world: World,
  spec: AssetSpec & Record<string, unknown>,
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
    profile: audioProfile(),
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
