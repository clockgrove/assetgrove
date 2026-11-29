// The change suite's lint rules (issue #575): Biome fails a change test file that imports
// node:child_process or sleeps for real, unless test/spawn-allowlist.json or
// test/sleep-allowlist.json names it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const biome = createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome");

test("lint fails a change test that spawns or sleeps, and passes an allowlisted one", () => {
  const dir = mkdtempSync(join(tmpdir(), "test-lint-"));
  try {
    cpSync("biome.json", join(dir, "biome.json"));
    cpSync("biome", join(dir, "biome"), { recursive: true });
    mkdirSync(join(dir, "test", "release"), { recursive: true });
    const code = [
      'import { execFile } from "node:child_process";',
      'import { setTimeout as delay } from "node:timers/promises";',
      "await new Promise((r) => setTimeout(r, 5));",
      "export { execFile, delay };",
    ].join("\n");
    // runs.test.ts is on both allowlists; a release file is outside the change suite.
    const files = ["test/probe.test.ts", "test/runs.test.ts", "test/release/probe.test.ts"];
    for (const file of files) writeFileSync(join(dir, file), `${code}\n`);
    const run = spawnSync(
      process.execPath,
      [biome, "lint", "--vcs-enabled=false", "--reporter=github", ...files],
      { cwd: dir, encoding: "utf8" },
    );
    const lines = run.stdout.split(/\r?\n/).filter((line) => line.startsWith("::"));
    const at = (file: string) =>
      lines.filter((line) => line.replaceAll("\\", "/").includes(`/${file},`));
    const probe = at("test/probe.test.ts");
    assert.equal(probe.filter((line) => /calls functions, not processes/.test(line)).length, 1);
    assert.equal(probe.filter((line) => /never sleeps/.test(line)).length, 2);
    assert.deepEqual([...at("test/runs.test.ts"), ...at("test/release/probe.test.ts")], []);
    assert.notEqual(run.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
