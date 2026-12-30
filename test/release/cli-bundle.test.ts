/**
 * The built CLI bundled into one file: esbuild bundles `dist/cli.js`, and `look sample` run
 * from that bundle, where no `node_modules` holds colorjs.io, prints the tokens of the unbundled
 * CLI. A dependency loaded by a specifier a bundler cannot follow is missing from the bundle.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cli } from "../../src/testing/cli.ts";
import { build } from "esbuild";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../..", import.meta.url));
/**
 * Left out of the bundle by design: jsonc-parser's `main` is a UMD build whose own `require`s a
 * bundler cannot follow, so it is installed beside the bundle. Node's built-ins stay out too.
 */
const EXTERNAL = ["jsonc-parser"];

/** Ground, ink, a mid tone and a small red accent. */
function art(): Uint8Array {
  const image = createRaster(40, 40);
  for (let y = 0; y < 40; y++)
    for (let x = 0; x < 40; x++) {
      const accent = x >= 20 && x < 24 && y >= 20 && y < 24;
      const c = accent
        ? [200, 30, 40]
        : y < 6
          ? [40, 36, 48]
          : x < 12
            ? [120, 110, 95]
            : [215, 215, 215];
      setPixel(image, x, y, [...c, 255]);
    }
  return encodePng(image);
}

test("look sample run from the CLI bundled into one file prints the unbundled CLI's tokens", async (t) => {
  // A package directory outside the checkout: its manifest (an ES module package) and policy
  // files, which the CLI reads beside dist/, the built dist/, and only the external packages.
  const pkg = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-bundle-")));
  t.after(() => rm(pkg, { recursive: true, force: true }));
  await cp(join(root, "package.json"), join(pkg, "package.json"));
  await cp(join(root, "policy"), join(pkg, "policy"), { recursive: true });
  for (const name of EXTERNAL)
    await cp(realpathSync(join(root, "node_modules", name)), join(pkg, "node_modules", name), {
      recursive: true,
    });
  const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
  const config = join(root, "tsconfig.build.json");
  await exec(process.execPath, [
    tsc,
    "-p",
    config,
    "--outDir",
    join(pkg, "dist"),
    "--declaration",
    "false",
    "--noCheck",
  ]);
  const bundle = join(pkg, "dist", "bundle", "cli.mjs");
  await build({
    entryPoints: [join(pkg, "dist", "cli.js")],
    outfile: bundle,
    bundle: true,
    platform: "node",
    format: "esm",
    external: EXTERNAL,
    nodePaths: [join(root, "node_modules")],
    // CommonJS dependencies call require(), which an ES module has not. The banner is not renamed
    // with the bundle, so its import takes a name no dependency's own top-level import takes
    // (fflate's Node build imports createRequire).
    banner: {
      js: 'import { createRequire as bundleRequire } from "node:module"; const require = bundleRequire(import.meta.url);',
    },
    logLevel: "silent",
  });
  const image = join(pkg, "ref.png");
  await writeFile(image, art());
  const args = ["look", "sample", "--image", image, "--segment", "none", "--json"];

  const bundled = await exec(process.execPath, [bundle, ...args], { cwd: pkg }).catch(
    (error: { stdout: string; stderr: string }) => assert.fail(error.stdout + error.stderr),
  );
  const unbundled = await cli(args);
  assert.equal(unbundled.code, 0, unbundled.stderr);
  const tokens = (stdout: string) => JSON.parse(stdout).look.tokens;
  assert.deepEqual(tokens(bundled.stdout), tokens(unbundled.stdout));
});
