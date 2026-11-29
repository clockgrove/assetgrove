// Short commands start fast (#583): --help, --version and ls load no provider or codec SDK, which
// load at their use sites instead. A module-load hook in each child process records every package
// a module resolves to.
import "../fixtures/env.ts";
import { gitTarget } from "../fixtures/git.ts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const cli = join(root, "src", "cli.ts");

const HOOK = `
import { registerHooks } from "node:module";
import { writeFileSync } from "node:fs";
const seen = new Set();
registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    const m = /\\/node_modules\\/((?:@[^/]+\\/)?[^/]+)\\/(?!node_modules\\/)/.exec(result.url.replace(/\\/node_modules\\/\\.pnpm\\/[^/]+/g, ""));
    if (m) seen.add(m[1]);
    return result;
  },
});
process.on("exit", () => writeFileSync(process.env.LOADED_OUT, JSON.stringify([...seen])));
`;

/** The heavy SDKs a short command must not load. */
const HEAVY = [/^@auth0\/cose$/u, /^ai$/u, /^@ai-sdk\//u, /^music-metadata$/u];
const MCP_SERVER = /^@modelcontextprotocol\/server$/u;

const dir = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-startup-")));

/** Runs the CLI with the hook; returns its exit and the packages its modules resolved to. */
function loaded(args: string[], cwd = root): { status: number | null; packages: string[] } {
  const out = join(dir, `loaded-${args.join("_").replace(/\W/gu, "")}.json`);
  const run = spawnSync(
    process.execPath,
    ["--import", `data:text/javascript,${encodeURIComponent(HOOK)}`, cli, ...args],
    { cwd, env: { ...process.env, LOADED_OUT: out }, encoding: "utf8" },
  );
  assert.equal(run.error, undefined);
  return { status: run.status, packages: JSON.parse(readFileSync(out, "utf8")) as string[] };
}

function heavyIn(packages: string[]): string[] {
  return packages.filter((p) => [...HEAVY, MCP_SERVER].some((pattern) => pattern.test(p)));
}

test("--help, --version and ls load no provider, codec or MCP server SDK", () => {
  const project = gitTarget(join(dir, "project"));
  execFileSync(process.execPath, [
    cli,
    "init",
    "--directory",
    project,
    "--profile-preset",
    "sprite-32",
    "--style-preset",
    "flat-cartoon-kids",
    "--world",
    "Startup",
  ]);
  for (const [args, cwd] of [
    [["--help"], root],
    [["--version"], root],
    [["ls", "asset://my-game/"], project],
  ] as const) {
    const { status, packages } = loaded([...args], cwd);
    assert.equal(status, 0, `${args.join(" ")} failed`);
    // The hook saw the command's own imports, so an empty answer is not an unseen one.
    assert.ok(packages.includes("zod"), `${args.join(" ")}: the hook saw no package`);
    assert.deepEqual(heavyIn(packages), [], `${args.join(" ")} loaded a heavy SDK`);
  }
});

test("a command that serves MCP still loads the MCP server SDK", () => {
  // bible imports the MCP server module when it runs: the hook sees the package load.
  const { packages } = loaded(["bible", "describe", "--bible", join(dir, "missing.md")]);
  assert.deepEqual(heavyIn(packages), ["@modelcontextprotocol/server"]);
});
