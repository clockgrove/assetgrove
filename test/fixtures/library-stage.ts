import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AssetSpec, TargetProfile } from "../../src/types.ts";
import { type World, writeStyleBible } from "./synthetic.ts";

export const passingScript = fileURLToPath(new URL("./script.ts", import.meta.url));

export async function stageArgs(world: World, spec: AssetSpec, runs = world.runsDir) {
  const specPath = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(specPath, JSON.stringify(spec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  return [
    "stage",
    ...["--spec", specPath, "--bible", bible, "--profile", profile],
    ...["--runs", runs, "--candidates", "1"],
    ...["--provider-script", passingScript, "--json"],
  ];
}

export function configureStill(
  profile: TargetProfile,
  folder: string,
  manifest = "manifests/{{spec.assetId}}.json",
  fields: Record<string, unknown> = {},
) {
  profile.layout = { media: `${folder}/{{spec.assetId}}.{{output.extension}}`, manifest };
  profile.manifest = {
    assetId: "{{spec.assetId}}",
    review: { status: "pending" },
    contentHash: "{{output.sha256}}",
    ...fields,
  };
  delete profile.validator;
}
