import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "smol-toml";
import { createRunContext } from "../../src/commands/context.ts";
import { keysCommand } from "../../src/commands/keys.ts";
import { EXIT } from "../../src/errors.ts";
import { classify } from "../../src/commands/result.ts";
import type { ConfirmPort } from "../../src/confirm/prompt.ts";

const dir = mkdtempSync(join(realpathSync(tmpdir()), "assetgrove-keys-"));
const PROVIDERS = "vercel-ai-gateway,tripo";
const ANSWERS: Record<string, string> = {
  VERCEL_AI_GATEWAY_API_KEY: "synthetic-gateway-value",
  TRIPO_API_KEY: "synthetic-tripo-value",
};

const port = (answer: (label: string) => string | undefined): ConfirmPort => ({
  method: "tty",
  confirm: async () => false,
  secret: async (label) => answer(label),
});
const typed = (label: string) =>
  Object.entries(ANSWERS).find(([name]) => label.startsWith(name))?.[1];

const run = async (harness: string, config: string, prompt?: ConfirmPort) => {
  const ctx = await createRunContext({ log: () => {}, cwd: dir, env: process.env });
  try {
    return await keysCommand.run(
      { harness, providers: PROVIDERS, config },
      { ...ctx, ...(prompt && { prompt }) },
    );
  } catch (error) {
    return { exitCode: EXIT[classify(error).code], fields: {}, human: "" };
  }
};

test("claude-code: registers the server with both keys and keeps the rest of the file", async () => {
  const file = join(dir, "claude.json");
  writeFileSync(file, '{ "theme": "dark", "mcpServers": { "other": { "command": "x" } } }');
  const out = await run("claude-code", file, port(typed));
  assert.equal(out.exitCode, 0);
  const json = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(json.theme, "dark");
  assert.deepEqual(json.mcpServers.other, { command: "x" });
  assert.equal(json.mcpServers.assetgrove.type, "stdio");
  assert.deepEqual(json.mcpServers.assetgrove.env, ANSWERS);
  assert.deepEqual(
    (out.fields["keys"] as { set: boolean }[]).map((k) => k.set),
    [true, true],
  );
  const shown = JSON.stringify(out) + out.human;
  for (const value of Object.values(ANSWERS)) assert.ok(!shown.includes(value));
});

test("codex: writes TOML, keeps other tables and replaces on a rerun", async () => {
  const file = join(dir, "config.toml");
  writeFileSync(file, '[mcp_servers.other]\ncommand = "y"\n');
  await run("codex", file, port(typed));
  await run(
    "codex",
    file,
    port((label) => (label.startsWith("TRIPO") ? "synthetic-new" : "")),
  );
  const toml = parse(readFileSync(file, "utf8")) as {
    mcp_servers: Record<string, { env?: unknown; command?: unknown }>;
  };
  assert.equal(toml.mcp_servers["other"]?.command, "y");
  assert.deepEqual(
    { ...(toml.mcp_servers["assetgrove"]?.env as object) },
    {
      ...ANSWERS,
      TRIPO_API_KEY: "synthetic-new",
    },
  );
  assert.equal(readFileSync(file, "utf8").split("[mcp_servers.assetgrove]").length, 2);
});

test("keys refuses without a secret prompt, writes nothing on cancel, keeps an empty answer", async () => {
  const file = join(dir, "never.json");
  const plain = await run("claude-code", file, { method: "tty", confirm: async () => false });
  assert.equal(plain.exitCode, 2);
  assert.equal((await run("claude-code", file)).exitCode, 2);
  const cancelled = await run(
    "claude-code",
    file,
    port(() => undefined),
  );
  assert.equal(cancelled.exitCode, 8);
  assert.equal(existsSync(file), false);
  const none = await run(
    "claude-code",
    file,
    port(() => ""),
  );
  assert.equal(none.exitCode, 2);
  assert.equal(existsSync(file), false);
});
