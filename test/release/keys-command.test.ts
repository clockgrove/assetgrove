import "../fixtures/env.ts";
import { resetSettings, writeSettings } from "../fixtures/env.ts";
import { gitTarget } from "../fixtures/git.ts";
import assert from "node:assert/strict";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "@decimalturn/toml-patch";
import { createRunContext } from "../../src/commands/context.ts";
import { keysCommand } from "../../src/commands/keys.ts";
import { EXIT } from "../../src/errors.ts";
import { classify } from "../../src/commands/result.ts";
import type { ConfirmPort } from "../../src/confirm/prompt.ts";

const dir = mkdtempSync(join(realpathSync(tmpdir()), "assetgrove-keys-"));
const keyedFixture = fileURLToPath(new URL("../fixtures/extension-keyed-package", import.meta.url));
const KEYED_PACKAGE = "assetgrove-fixture-keyed";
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
  assert.equal(readFileSync(file, "utf8").split("mcp_servers.assetgrove").length, 2);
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

test("keys refuses a config file inside the project before asking", async () => {
  const file = join(process.cwd(), "keys-command-inside.json");
  let asked = false;
  const out = await run(
    "claude-code",
    file,
    port(() => {
      asked = true;
      return "synthetic";
    }),
  );
  assert.equal(out.exitCode, 2);
  assert.equal(asked, false);
  assert.equal(existsSync(file), false);
});

test("keys writes a config symlinked from inside the project at its target outside it", async (t) => {
  const outside = join(dir, "linked-target.json");
  writeFileSync(outside, '{ "theme": "dark" }');
  const inside = mkdtempSync(join(process.cwd(), ".keys-command-link-"));
  try {
    const link = join(inside, "config.json");
    try {
      symlinkSync(outside, link);
    } catch {
      t.skip("symlinks are not available here");
      return;
    }
    assert.equal((await run("claude-code", link, port(typed))).exitCode, 0);
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.deepEqual(readdirSync(inside), ["config.json"]);
    const json = JSON.parse(readFileSync(outside, "utf8"));
    assert.equal(json.theme, "dark");
    assert.deepEqual(json.mcpServers.assetgrove.env, ANSWERS);
  } finally {
    rmSync(inside, { recursive: true, force: true });
  }
});

test("keys writes the file owner-only, even over a 0644 file", async () => {
  if (process.platform === "win32") return;
  const file = join(dir, "mode.json");
  writeFileSync(file, "{}");
  chmodSync(file, 0o644);
  assert.equal((await run("claude-code", file, port(typed))).exitCode, 0);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("keys keeps an existing entry's access and enablement settings", async () => {
  const copilot = join(dir, "mcp-config.json");
  writeFileSync(
    copilot,
    JSON.stringify({
      mcpServers: { assetgrove: { type: "local", command: "old", tools: ["doctor"] } },
    }),
  );
  assert.equal((await run("copilot-cli", copilot, port(typed))).exitCode, 0);
  const entry = JSON.parse(readFileSync(copilot, "utf8")).mcpServers.assetgrove;
  assert.deepEqual(entry.tools, ["doctor"]);
  assert.deepEqual(entry.env, ANSWERS);

  const codex = join(dir, "enabled.toml");
  writeFileSync(codex, '[mcp_servers.assetgrove]\ncommand = "old"\nenabled = false\n');
  assert.equal((await run("codex", codex, port(typed))).exitCode, 0);
  const toml = parse(readFileSync(codex, "utf8")) as {
    mcp_servers: Record<string, Record<string, unknown>>;
  };
  assert.equal(toml.mcp_servers["assetgrove"]?.["enabled"], false);
  assert.deepEqual({ ...(toml.mcp_servers["assetgrove"]?.["env"] as object) }, ANSWERS);
});

test("keys turns an HTTP registration into a stdio one, dropping the remote transport's settings", async () => {
  const codex = join(dir, "remote.toml");
  writeFileSync(
    codex,
    '[mcp_servers.assetgrove]\nurl = "https://mcp.example/mcp"\nbearer_token_env_var = "T"\noauth_resource = "https://mcp.example"\nstartup_timeout_sec = 20\n',
  );
  assert.equal((await run("codex", codex, port(typed))).exitCode, 0);
  const toml = parse(readFileSync(codex, "utf8")) as {
    mcp_servers: Record<string, Record<string, unknown>>;
  };
  const entry = toml.mcp_servers["assetgrove"]!;
  assert.equal(entry["url"], undefined);
  assert.equal(entry["bearer_token_env_var"], undefined);
  assert.equal(entry["oauth_resource"], undefined);
  assert.equal(entry["command"], "node");
  assert.equal(entry["startup_timeout_sec"], 20);

  const claude = join(dir, "remote.json");
  writeFileSync(
    claude,
    JSON.stringify({
      mcpServers: {
        assetgrove: { type: "http", url: "https://mcp.example/mcp", headers: { A: "b" } },
      },
    }),
  );
  assert.equal((await run("claude-code", claude, port(typed))).exitCode, 0);
  const json = JSON.parse(readFileSync(claude, "utf8")).mcpServers.assetgrove;
  assert.deepEqual(
    [json.type, json.url, json.headers, json.command],
    ["stdio", undefined, undefined, "node"],
  );
});

test("keys leaves a table example inside a multiline string as it is", async () => {
  const file = join(dir, "multiline.toml");
  const text =
    '# comment kept\ndeveloper_instructions = """\nExample:\n[mcp_servers.assetgrove]\ncommand = "node"\n[note]\nend\n"""\n';
  writeFileSync(file, text);
  assert.equal((await run("codex", file, port(typed))).exitCode, 0);
  const written = readFileSync(file, "utf8");
  assert.ok(written.startsWith(text));
  const toml = parse(written) as {
    developer_instructions: string;
    mcp_servers: Record<string, Record<string, unknown>>;
  };
  assert.equal(toml.developer_instructions, parse(text).developer_instructions);
  assert.deepEqual({ ...(toml.mcp_servers["assetgrove"]?.["env"] as object) }, ANSWERS);
});

test("keys writes nothing when the registration changed while it was asking", async () => {
  const file = join(dir, "raced.json");
  const before = { mcpServers: { assetgrove: { command: "x", env: { TRIPO_API_KEY: "old" } } } };
  const during = { mcpServers: { assetgrove: { command: "x", env: { TRIPO_API_KEY: "newer" } } } };
  writeFileSync(file, JSON.stringify(before));
  const out = await run(
    "claude-code",
    file,
    port((label) => {
      writeFileSync(file, JSON.stringify(during));
      return label.startsWith("VERCEL") ? "synthetic-gateway-value" : "";
    }),
  );
  assert.equal(out.exitCode, 2);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), during);
});

test("keys writes nothing when the entry's command or args changed while it was asking", async () => {
  const file = join(dir, "raced-command.json");
  const env = { TRIPO_API_KEY: "old" };
  const before = { mcpServers: { assetgrove: { command: "x", args: ["a"], env } } };
  const during = { mcpServers: { assetgrove: { command: "y", args: ["b"], env } } };
  writeFileSync(file, JSON.stringify(before));
  const out = await run(
    "claude-code",
    file,
    port((label) => {
      writeFileSync(file, JSON.stringify(during));
      return label.startsWith("VERCEL") ? "synthetic-gateway-value" : "";
    }),
  );
  assert.equal(out.exitCode, 2);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), during);
});

test("keys refuses a config in another Git checkout, through a symlink too, before asking", async (t) => {
  const checkout = gitTarget(join(dir, "dotfiles"));
  const target = join(checkout, "claude.json");
  writeFileSync(target, "{}");
  let asked = false;
  const ask = port(() => {
    asked = true;
    return "synthetic";
  });
  assert.equal((await run("claude-code", target, ask)).exitCode, 2);
  const link = join(dir, "dotfiles-link.json");
  try {
    symlinkSync(target, link);
  } catch {
    t.skip("symlinks are not available here");
    return;
  }
  assert.equal((await run("claude-code", link, ask)).exitCode, 2);
  assert.equal(asked, false);
  assert.equal(readFileSync(target, "utf8"), "{}");
});

test("keys asks for a requested loaded pack adapter's key before its entry exists", async () => {
  const project = gitTarget(join(dir, "pack-game"));
  cpSync(keyedFixture, join(project, "node_modules", KEYED_PACKAGE), { recursive: true });
  writeFileSync(
    join(project, "package.json"),
    JSON.stringify({ private: true, dependencies: { [KEYED_PACKAGE]: "1.0.0" } }),
  );
  writeSettings({ extensions: [KEYED_PACKAGE], providers: {} });
  try {
    const ctx = await createRunContext({ log: () => {}, cwd: project, env: process.env });
    const asked: string[] = [];
    const ask = port((label) => {
      asked.push(label.split(" ")[0]!);
      return "synthetic";
    });
    const file = join(dir, "pack.json");
    const out = await keysCommand.run(
      { harness: "claude-code", providers: "tripo,keyed:paint", config: file },
      { ...ctx, prompt: ask },
    );
    assert.equal(out.exitCode, 0);
    assert.deepEqual(asked, ["TRIPO_API_KEY", "KEYED_API_KEY"]);
    asked.length = 0;
    await keysCommand.run(
      { harness: "claude-code", providers: "keyed:paint", config: join(dir, "pack-only.json") },
      { ...ctx, prompt: ask },
    );
    assert.deepEqual(asked, ["KEYED_API_KEY"]);
  } finally {
    resetSettings();
  }
});

test("keys asks for a keys store's variables hidden and registers them without printing them", async () => {
  const auth = {
    kind: "keys" as const,
    env: { id: "R2_ACCESS_KEY_ID", secret: "R2_SECRET_ACCESS_KEY" },
  };
  writeSettings({
    storage: {
      stores: { bucket: { uri: "s3://b/p", access: "read-write", auth } },
      repositories: {},
    },
  });
  try {
    const ask = (label: string) =>
      label.startsWith("R2_") ? `synthetic-${label.split(" ")[0]}` : "";
    const out = await run("claude-code", join(dir, "store.json"), port(ask));
    assert.equal(out.exitCode, 0);
    const written = JSON.parse(readFileSync(join(dir, "store.json"), "utf8"));
    assert.deepEqual(written.mcpServers.assetgrove.env, {
      R2_ACCESS_KEY_ID: "synthetic-R2_ACCESS_KEY_ID",
      R2_SECRET_ACCESS_KEY: "synthetic-R2_SECRET_ACCESS_KEY",
    });
    assert.deepEqual(out.fields["storeKeys"], [
      { store: "bucket", keyEnv: "R2_ACCESS_KEY_ID", set: true },
      { store: "bucket", keyEnv: "R2_SECRET_ACCESS_KEY", set: true },
    ]);
    assert.ok(!(JSON.stringify(out) + out.human).includes("synthetic-R2"));
  } finally {
    resetSettings();
  }
});

test("keys names the file to deny when --config moved it", async () => {
  const file = join(dir, "moved.json");
  const out = await run("claude-code", file, port(typed));
  assert.equal(out.fields["denyRead"], file);
  assert.match(out.human, /deny the agent reads of it/);
});
