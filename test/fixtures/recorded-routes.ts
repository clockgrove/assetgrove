import { writeSettings } from "./env.ts";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cli } from "../../src/testing/cli.ts";
import { fixtureLibrary } from "./library.ts";

export async function recordedRoutes(route: string, calls: unknown[]) {
  writeSettings({
    providers: { "vercel-ai-gateway": {}, "studio:west": { adapter: "vercel-ai-gateway" } },
  });
  const { dir, root } = fixtureLibrary();
  const file = "lantern.png.provenance.json";
  const path = join(root, file);
  const original = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...original, route, calls }));
  // Isolate the one asset for exact disclosure counts. Rebuild credits in the full target.
  const one = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-one-")));
  for (const name of ["lantern.md", "lantern.png", file])
    copyFileSync(join(root, name), join(one, name));
  const result = await cli(["disclosure", one, "--json"]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  return { summary: JSON.parse(result.stdout), dir, root };
}
