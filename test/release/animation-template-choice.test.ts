import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runAnimationQa, stripTarget } from "../../src/animation/commands.ts";
import type { StripTarget } from "../../src/animation/commands.ts";
import type { DecisionRequest } from "../../src/gateway/provider.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { encodePng } from "../../src/image/raster.ts";
import { defaultRoutes } from "../../src/routes.ts";
import type { TargetProfile } from "../../src/types.ts";
import { syntheticStrip } from "../fixtures/strip.ts";
import type { StripOptions } from "../fixtures/strip.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

const profile: TargetProfile = {
  ...syntheticProfile(),
  style: { alpha: { mode: "binary" }, color: { rule: "full" } },
  frames: { width: 64, height: 64, durationMs: 100 },
};

async function strip(
  name: string,
  opts: Partial<StripOptions>,
  family: string,
  extra: { subject?: string; template?: string } = {},
): Promise<StripTarget> {
  const root = await mkdtemp(join(tmpdir(), "assetgrove-template-choice-"));
  const { strip: raster } = syntheticStrip({ count: 8, style: "flat", motion: "walk", ...opts });
  const path = join(root, `${name}.png`);
  await writeFile(path, encodePng(raster));
  return stripTarget({ path, family, profile, ...extra });
}

interface Setup {
  /** What the motion-template decision answers, with its cost. */
  answer?: (request: DecisionRequest) => string;
  costUsd?: number;
}

function provider({ answer = () => "none", costUsd = 0 }: Setup = {}) {
  const asked: DecisionRequest[] = [];
  const scripted = new ScriptedProvider({
    image: () => {
      throw new Error("no image calls expected");
    },
    vision: () => {
      throw new Error("no vision calls expected");
    },
    // Every identity-flicker decision answers that the identity holds.
    decide: () => ({ answer: { type: "boolean", probability: 0.03 }, costUsd: 0.01 }),
    motionTemplate: (request) => {
      asked.push(request);
      return { answer: { type: "choice", choice: answer(request) }, costUsd };
    },
  });
  return { scripted, asked };
}

const qaRun = async (targets: StripTarget[], setup?: Setup, vision = true) => {
  const { scripted, asked } = provider(setup);
  const out = await mkdtemp(join(tmpdir(), "assetgrove-template-qa-"));
  const run = await runAnimationQa({
    targets,
    outDir: out,
    routes: defaultRoutes,
    capUsd: 5,
    provider: { provider: scripted, name: "scripted" },
    vision,
  });
  return { ...run, scripted, asked, outDir: out };
};

test("the decision is made once per family and subject, and counts against the run's spend", async () => {
  const a = await strip("fly-a", {}, "fly", { subject: "a bat" });
  const b = await strip("fly-b", {}, "fly", { subject: "a bat" });
  const c = await strip("fly-c", {}, "fly", { subject: "a moth" });
  const one = await qaRun([a, b], { costUsd: 0.0005 }, false);
  assert.equal(one.asked.length, 1);
  assert.equal(one.spentUsd.toFixed(4), "0.0005");
  const two = await qaRun([a, b, c], { costUsd: 0.0005 }, false);
  assert.equal(two.asked.length, 2);
  assert.equal(two.spentUsd.toFixed(4), "0.0010");
});
