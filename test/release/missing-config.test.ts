import "../fixtures/command-directory.ts";
import { settingsPath } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { PassThrough } from "node:stream";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createRunContext, settingsScope } from "../../src/commands/context.ts";
import { serveMcp } from "../../src/mcp.ts";
import { formatLine } from "../../src/formats.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";

test("a missing explicit settings file gives repair steps to diagnostics and blocks spend", async () => {
  const { dir, profile } = await syntheticWorld();
  const target = realpathSync(dir);
  await mkdir(join(target, ".assetgrove"), { recursive: true });
  const file = join(target, ".assetgrove", "profile.json");
  await writeFile(file, JSON.stringify(profile));
  const path = settingsPath + ".missing";
  const env = { ...process.env, ASSETGROVE_CONFIG: path };
  for (const args of [
    ["doctor", "--offline", "--target", target],
    ["settings", "path"],
    ["status", "--target", target],
  ]) {
    const result = await cli([...args, "--json"], { env });
    const data = JSON.parse(result.stdout);
    assert.equal(result.code, args[0] === "doctor" ? 2 : 0, result.stdout);
    const { fix } = data.missingConfig;
    assert.deepEqual(data.missingConfig, {
      path,
      exists: false,
      format: formatLine("settings"),
      fix,
    });
    assert.ok(fix.includes(JSON.stringify({ format: formatLine("settings") })));
    if (args[0] === "doctor") assert.equal(data.ready.fixes[0], fix);
    assert.ok((await cli(args, { env })).stdout.includes(fix));
  }
  const stage = await cli(["stage", "--spec", file, "--bible", file, "--profile", file, "--json"], {
    env,
  });
  assert.equal(JSON.parse(stage.stdout).error.code, "settings_invalid");
  assert.equal(existsSync(path), false);
});

test("MCP starts with missing settings but still refuses stage", async (t) => {
  const path = settingsPath + ".missing";
  const client = new Client({ name: "testing", version: "1" });
  // The CLI's mcp scope enables missing-file diagnostics before the first request.
  const ctx = await createRunContext({
    ...settingsScope({}, "mcp"),
    env: { ASSETGROVE_CONFIG: path },
    log: () => {},
  });
  const input = new PassThrough();
  const output = new PassThrough();
  const serving = serveMcp(ctx, input, output);
  t.after(async () => {
    input.end();
    await serving;
    await client.close();
  });
  // Stdio framing is bidirectional. The client reads the server's output and vice versa.
  await Promise.race([
    client.connect(new StdioServerTransport(output, input)),
    serving.then(() => assert.fail("server ended before initialization")),
  ]);
  const call = async (name: string, args: Record<string, string>) =>
    (await client.callTool({ name, arguments: args })).structuredContent;
  assert.partialDeepStrictEqual(await call("settings", { action: "path" }), {
    missingConfig: { path, format: formatLine("settings") },
  });
  assert.partialDeepStrictEqual(await call("stage", { spec: "s", profile: "p", bible: "b" }), {
    error: { code: "settings_invalid" },
  });
});
