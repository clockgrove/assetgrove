// Build from the same sources as the CLI. Only the public declaration is shipped.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import manifest from "../packages/assetgrove-make/package.json" with { type: "json" };

const dist = "packages/assetgrove-make/dist";
const temp = mkdtempSync(join(tmpdir(), "make-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "-p",
      "tsconfig.build.json",
      "--emitDeclarationOnly",
      "--outDir",
      temp,
    ],
    { stdio: "inherit" },
  );
  const types = join(temp, "make.d.ts");
  if (/\bimport\b/.test(readFileSync(types, "utf8")))
    throw new Error("make must have a self-contained declaration");
  mkdirSync(dist, { recursive: true });
  copyFileSync(types, join(dist, "index.d.ts"));
} finally {
  rmSync(temp, { recursive: true, force: true });
}

const result = await build({
  entryPoints: ["src/make.ts"],
  bundle: true,
  platform: "node",
  target: "node26",
  format: "esm",
  packages: "external",
  outfile: join(dist, "index.js"),
  metafile: true,
  plugins: [
    {
      name: "shared-sources",
      setup(builder) {
        // ktx-parse declares sideEffects: false. External imports otherwise survive
        // even when no texture reader or writer is reachable.
        builder.onResolve({ filter: /^ktx-parse$/ }, ({ path }) => ({
          path,
          external: true,
          sideEffects: false,
        }));
        // Shared modules also export authoring functions. No setup imports are needed for generation.
        builder.onResolve({ filter: /^\.\.?\/.*\.ts$/ }, ({ path, resolveDir }) => ({
          path: resolve(resolveDir, path),
          sideEffects: false,
        }));
      },
    },
  ],
});
for (const output of Object.values(result.metafile.outputs)) {
  for (const { path } of output.imports) {
    if (
      !isBuiltin(path) &&
      !Object.keys(manifest.dependencies).some(
        (name) => path === name || path.startsWith(name + "/"),
      )
    )
      throw new Error(`Undeclared runtime dependency: ${path}`);
  }
  console.log(`${manifest.name} built (${output.bytes} bytes JS)`);
}
await import(new URL("../packages/assetgrove-make/dist/index.js", import.meta.url).href);
