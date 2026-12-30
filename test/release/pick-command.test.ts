import { useAttended } from "../fixtures/env.ts";
import { inProject } from "../fixtures/request-change.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { cli } from "../../src/testing/cli.ts";
import { connectMcp } from "../../src/testing/mcp.ts";

test("pick help shares its confirmation guidance with the MCP tool", async (t) => {
  const client = new Client({ name: "testing", version: "1" });
  await connectMcp(client);
  t.after(() => client.close());
  const pick = (await client.listTools()).tools.find((tool) => tool.name === "pick");
  assert.ok(pick?.description);
  const help = await cli(["pick", "--help"]);
  assert.equal(help.code, 0);
  assert.ok(help.stdout.includes(pick.description));
});

test("confirmCommand reaches the installed CLI without a global executable", async (t) => {
  useAttended();
  const cwd = await mkdtemp(join(tmpdir(), "local-cli-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const dir = join("node_modules", ".bin");
  await mkdir(join(cwd, dir), { recursive: true });
  const win = process.platform === "win32";
  const bin = join(dir, win ? "assetgrove.cmd" : "assetgrove");
  const cliPath = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
  await writeFile(join(cwd, bin), win ? "@exit /b 1\r\n" : "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const result = await inProject(cwd, () =>
    cli(["settings", "change", "--run-usd", "5", "--json"]),
  );
  assert.equal(result.code, 8, result.stderr);
  const { id, confirmCommand } = JSON.parse(result.stdout).error.confirmation;
  const quote = (path: string) => (win ? `"${path}"` : `'${path.replaceAll("'", "'\\''")}'`);
  // confirm.test.ts runs the program part in both Windows shells; here it is only the full path.
  const [program, rest] = confirmCommand.split(` ${quote(cliPath)} `);
  assert.equal(
    win ? program.replaceAll('"', "") : program,
    win ? process.execPath : quote(process.execPath),
  );
  assert.equal(rest, `confirm ${id}`);
  const run = spawnSync(confirmCommand, { cwd, shell: true, encoding: "utf8" });
  assert.equal(run.status, 2, run.stderr);
  assert.equal(run.stderr, (await inProject(cwd, () => cli(["confirm", id]))).stderr);
});
