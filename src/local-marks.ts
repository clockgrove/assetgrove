/**
 * Where the marks of `use: local` come from beyond the bibles a command loads itself: the
 * project's own bible, registered when a command starts, so a command run without naming that
 * bible still refuses to send an image it marks; and the media file of each library asset a bible's
 * style reference marks local, so a command that sends that file by path is refused too.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseBible } from "./bible.ts";
import { BIBLE_PATH } from "./init.ts";
import { markBible } from "./local-use.ts";
import { loadAssets, mediaPath, openProject, projectDir } from "./tree/project.ts";

/**
 * The media file of each library asset the bible's style references mark local, by asset id. An
 * asset that cannot be found (no project, no such asset, a path that leaves the library) is left
 * out: choosing style references refuses it by its id.
 */
export async function localAssetFiles(
  bibleDir: string,
  bible: { styleReferences?: { asset?: string; use?: string }[] },
): Promise<Map<string, string>> {
  const ids = (bible.styleReferences ?? []).flatMap((e) =>
    e.use === "local" && e.asset !== undefined ? [e.asset] : [],
  );
  const files = new Map<string, string>();
  if (ids.length === 0) return files;
  try {
    const dir = projectDir(undefined, bibleDir);
    // Only the library is read: nothing is written under the state directory.
    const project = await openProject(dir, dir);
    const assets = loadAssets(project);
    for (const id of ids) {
      const asset = assets.get(id);
      if (asset === undefined) continue;
      try {
        files.set(id, mediaPath(project, asset));
      } catch {
        // A media path that leaves the library: the asset is refused where it is chosen.
      }
    }
  } catch {
    // No project to look the assets up in.
  }
  return files;
}

/**
 * Registers the marks of the project's own bible (`.assetgrove/art-direction/BIBLE.md` of the
 * project at `target`, else of the working directory's), when it has one that parses. A bible that
 * does not parse marks nothing here; a command that loads it refuses it as before. A command given
 * the bible reads its images beside the path it is given (`loadBible`), so when `BIBLE.md` itself is
 * a link, the images beside the link are marked as well as those beside its target.
 */
export async function markProjectBible(target?: string): Promise<void> {
  const found = resolve(join(projectDir(target), BIBLE_PATH));
  if (!existsSync(found)) return;
  // By its real path, as a --bible one is: on Windows the working directory keeps a junction's path.
  const path = realpathSync(found);
  let data;
  try {
    data = parseBible(readFileSync(path, "utf8"), "style-bible", path).data;
  } catch {
    return;
  }
  markBible(path, dirname(path), data, await localAssetFiles(dirname(path), data));
  const beside = dirname(found);
  if (realpathSync(beside) !== dirname(path))
    markBible(found, beside, data, await localAssetFiles(beside, data));
}
