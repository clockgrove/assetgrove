import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { fixtureLibrary as build, type FixtureLibrary, LIBRARY_ROOT, RUN_ID } from "./library.ts";
import type { World } from "./synthetic.ts";
export { GAME, RUN_ID, sha256, type FixtureLibrary } from "./library.ts";

const cleanup = new Set<string>();
after(() => {
  for (const dir of cleanup) rmSync(dir, { recursive: true, force: true });
});

function temp() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "release-library-")));
  cleanup.add(dir);
  return dir;
}

let seed: FixtureLibrary | undefined;

/** Encode the large noise PNG once. Copies can coexist, even within one test. */
export function fixtureLibrary(): FixtureLibrary {
  if (!seed) {
    const original = build();
    seed = original;
    cleanup.add(original.dir);
  }
  const dir = temp();
  cpSync(seed.dir, dir, { recursive: true });
  const runsDir = join(dir, ".assetgrove", "runs");
  const path = join(runsDir, RUN_ID, "run.json");
  const run = JSON.parse(readFileSync(path, "utf8"));
  run.picked.target = dir;
  writeFileSync(path, JSON.stringify(run, null, 2) + "\n");
  return { dir, root: join(dir, LIBRARY_ROOT), runsDir, versions: structuredClone(seed.versions) };
}

/** For serial tests only. Restore at the original path because runs record absolute paths. */
export function reuseWorld<T extends { world: World }>(create: () => Promise<T>) {
  let snapshot: T | undefined;
  let backup: string;
  return async () => {
    if (!snapshot) {
      snapshot = await create();
      backup = temp();
      cpSync(snapshot.world.dir, backup, { recursive: true });
      const dir = snapshot.world.dir;
      cleanup.add(dir);
    } else {
      const dir = snapshot.world.dir;
      rmSync(dir, { recursive: true, force: true });
      cpSync(backup, dir, { recursive: true });
    }
    return structuredClone(snapshot);
  };
}
