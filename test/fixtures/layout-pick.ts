import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { imageGenerators } from "../../src/generators/image.ts";
import { pick } from "../../src/handoff.ts";
import { stage } from "../../src/loop.ts";
import { defaultRoutes } from "../../src/routes.ts";
import type { AssetSpec } from "../../src/types.ts";
import { scriptedProvider, type World } from "./synthetic.ts";

/** Build the card and manifest through the real layout writer for library check. */
export async function pickStill(world: World, spec: AssetSpec, provider = scriptedProvider()) {
  await writeFile(join(world.dir, "profile.json"), JSON.stringify(world.profile));
  const { runDir } = await stage({
    ...world,
    spec,
    specDir: world.dir,
    routes: defaultRoutes,
    providerName: "scripted",
    generators: imageGenerators,
    candidates: 1,
    provider,
  });
  return pick({ runDir, candidateId: "c1", targetDir: world.targetDir });
}
