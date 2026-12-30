import "../fixtures/env.ts";

/**
 * The replacement preview lists each preset's known usage of the asset it replaces:
 * `details.usage` and the summary, outside the digest, with the context a preset's `usage` gets.
 */
import { settingsPath } from "../fixtures/env.ts";
import assert from "node:assert/strict";

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { z } from "zod";

import { PRESETS } from "../../src/handoff/presets/index.ts";
import type {
  HandoffPreset,
  PresetRegistry,
  UsageContext,
  UsageReport,
} from "../../src/handoff/presets/index.ts";
import { replacementUsage } from "../../src/handoff/usage.ts";

import { syntheticWorld } from "../fixtures/synthetic.ts";

const _configDir = dirname(settingsPath);

function fakeRegistry(usage: (ctx: UsageContext) => Promise<UsageReport>): PresetRegistry {
  const fake: HandoffPreset = {
    name: "fake:usage",
    optionsSchema: z.object({}).passthrough(),
    write: async () => [],
    check: async () => [],
    usage: async (ctx) => usage(ctx),
  };
  return { presets: new Map([...PRESETS, [fake.name, fake]]) };
}

const HANDOFF = [{ preset: "manifest" }, { preset: "fake:usage" }];

test("a preset neither reads nor lists the settings or state directories inside the target", async () => {
  const world = await syntheticWorld();
  await mkdir(join(world.targetDir, "assets/source/fern"), { recursive: true });
  await writeFile(join(world.targetDir, "assets/source/fern/shelter.png"), "media");
  const settingsInside = join(world.targetDir, "assetgrove-config");
  const stateInside = join(world.targetDir, "assetgrove-state");
  for (const dir of [settingsInside, stateInside]) {
    await mkdir(join(dir, "confirmations"), { recursive: true });
    await writeFile(join(dir, "confirmations", "secret.json"), "{}");
  }

  let listed: string[] = [];
  let listedInside: string[] = ["unset"];
  const registry = fakeRegistry(async () => ({ asset: { path: "x" }, references: [] }));
  registry.presets.get("fake:usage")!.usage = async (ctx, _o, read) => {
    listed = (await ctx.list("")).map((e) => e.path);
    listedInside = (await ctx.list("assetgrove-state")).map((e) => e.path);
    for (const path of [
      "assetgrove-config/confirmations/secret.json",
      "assetgrove-state/confirmations/secret.json",
    ])
      await assert.rejects(read(path));
    return { asset: { path: "x" }, references: [] };
  };
  await replacementUsage({
    profile: { ...world.profile, handoff: HANDOFF } as never,
    assetId: "fern-shelter",
    media: join(world.targetDir, "assets/source/fern/shelter.png"),
    targetDir: world.targetDir,
    registry,
    stateDir: stateInside,
    configDir: settingsInside,
  });

  assert.ok(listed.includes("assets/source/fern/shelter.png"), listed.join(", "));
  assert.deepEqual(
    listed.filter((p) => p.startsWith("assetgrove-")),
    [],
  );
  assert.deepEqual(listedInside, []);
});
