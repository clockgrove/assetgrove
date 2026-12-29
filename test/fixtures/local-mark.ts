import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { BIBLE_PRESETS, serializeBible } from "../../src/bible.ts";
import { BIBLE_PATH } from "../../src/init.ts";

/** Marks `file` local in the project's own bible (`.assetgrove/art-direction/BIBLE.md`) of `target`. */
export async function markLocal(target: string, file: string): Promise<string> {
  const data = structuredClone(BIBLE_PRESETS["cozy-storybook"]!);
  data.referenceLicense = "NOASSERTION";
  data.world = "Synthetic";
  const bible = join(target, BIBLE_PATH);
  await mkdir(dirname(bible), { recursive: true });
  const path = relative(realpathSync(dirname(bible)), realpathSync(file));
  data.anchors.positive = [{ path: path.split(sep).join("/"), role: "mood", use: "local" }];
  await writeFile(bible, serializeBible(data, "# Synthetic\n\n## Do's and Don'ts\nDo.\n"));
  return realpathSync(bible);
}
