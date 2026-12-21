import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

// Biome lints only files on disk (stdin gets no diagnostics), so each case is written under src/ and
// test/ of a folder that holds the repository's own biome.json and boundary plugin.
const biome = createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome");

/** Biome's GitHub-reporter lines (`::error title=…,file=…::message`) for `code` in src/ and test/. */
function lint(code: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), "core-boundary-"));
  try {
    copyFileSync("biome.json", join(dir, "biome.json"));
    // biome.json names every plugin in biome/; one missing and Biome loads no configuration and reports nothing.
    cpSync("biome", join(dir, "biome"), { recursive: true });
    for (const folder of ["src", "test"]) {
      mkdirSync(join(dir, folder));
      writeFileSync(join(dir, folder, "probe.ts"), `${code}\n`);
    }
    const run = spawnSync(
      process.execPath,
      [biome, "lint", "--vcs-enabled=false", "--reporter=github", "src/probe.ts", "test/probe.ts"],
      { cwd: dir, encoding: "utf8" },
    );
    return run.stdout.split(/\r?\n/).filter((line) => line.startsWith("::"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("core never imports the search stack", () => {
  const cases: Array<[string, string]> = [
    ["static import", 'import "@lancedb/lancedb";'],
    ["static import of GroveIndex", 'import "@clockgrove/groveindex";'],
    ["dynamic import of GroveIndex", 'await import("@clockgrove/groveindex");'],
    ["re-export", 'export * from "@huggingface/transformers";'],
    ["dynamic import", 'await import("@huggingface/transformers");'],
    ["dynamic import of the package", 'await import("@clockgrove/assetgrove-search");'],
    ["type-only import type", 'export type S = import("@clockgrove/assetgrove-search").Store;'],
  ];
  for (const [name, code] of cases) {
    it(`fails lint on a ${name}`, () => {
      const lines = lint(code);
      for (const file of ["src/probe.ts", "test/probe.ts"]) {
        assert.ok(
          lines.some(
            (line) => /Core never imports/.test(line) && line.replaceAll("\\", "/").includes(file),
          ),
          `${file}: ${JSON.stringify(lines)}`,
        );
      }
    });
  }
});
