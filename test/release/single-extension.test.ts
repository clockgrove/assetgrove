import assert from "node:assert/strict";
import { cp, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { cli } from "../../src/testing/cli.ts";
import { writeSettings } from "../fixtures/env.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("a single-frame extension can stage without core still inputs", async () => {
  const world = await syntheticWorld();
  const { dir } = world;
  const name = "assetgrove-fixture-extension";
  const pkg = join(dir, "node_modules", name);
  await cp(join(import.meta.dirname, "../fixtures/extension-package"), pkg, { recursive: true });
  await rename(join(pkg, "index.js"), join(pkg, "tile.js"));
  await writeFile(
    join(pkg, "index.js"),
    `import tile from "./tile.js";
    export default function extension(ctx) {
      const pack = tile(ctx);
      pack.kinds[0].frames = "single";
      return pack;
    }`,
  );
  await writeFile(join(dir, "package.json"), JSON.stringify({ dependencies: { [name]: "1.0.0" } }));
  writeSettings({ extensions: [name] });
  const bible = await syntheticBibleMd(world, (data) => {
    delete data.perspective;
  });
  const spec = join(dir, "spec.json");
  const profile = join(dir, "profile.json");
  await writeFile(
    spec,
    JSON.stringify({ kind: "fixture:tile", assetId: "tile-1", animationFamily: "idle" }),
  );
  await writeFile(
    profile,
    JSON.stringify({ ...world.profile, frames: undefined, validator: undefined }),
  );
  const result = await cli(
    ["stage", "--spec", spec, "--profile", profile, "--bible", bible, "--dry-run", "--json"],
    { cwd: dir },
  );
  assert.equal(result.code, 0, result.stdout + result.stderr);
});
