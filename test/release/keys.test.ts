import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { CORE_ADAPTERS } from "../../src/providers/adapter.ts";
import { HARNESSES, keyRecipe } from "../../src/keys.ts";

const markers = (text: string): string[] =>
  [...text.matchAll(/`key:([a-z0-9.-]+)`/g)].map((match) => match[1]!).sort();

const ids = (harnesses: readonly string[]): string[] =>
  harnesses.flatMap((harness) => keyRecipe(harness).steps.map((step) => step.id)).sort();

test("every harness has steps with unique ids prefixed by the harness", () => {
  for (const harness of HARNESSES) {
    const recipe = keyRecipe(harness);
    assert.equal(recipe.harness, harness);
    assert.ok(recipe.steps.length >= 1);
    assert.ok(recipe.limits.length >= 1);
    const stepIds = recipe.steps.map((step) => step.id);
    assert.equal(new Set(stepIds).size, stepIds.length);
    for (const id of stepIds) assert.match(id, new RegExp(`^${harness}\\.[a-z0-9-]+$`));
  }
});

test("claude-code steps deny Read and Edit of configDir and stateDir", () => {
  const cases = [
    { dirs: undefined, config: "<configDir>", state: "<stateDir>" },
    {
      dirs: {
        configDir: "/home/a/.config/assetgrove",
        stateDir: "/home/a/.local/state/assetgrove",
      },
      config: "home/a/.config/assetgrove",
      state: "home/a/.local/state/assetgrove",
    },
    {
      dirs: { configDir: "C:\\Users\\a\\cfg", stateDir: "C:\\Users\\a\\st" },
      config: "c/Users/a/cfg",
      state: "c/Users/a/st",
    },
  ];
  for (const { dirs, config, state } of cases) {
    const deny = keyRecipe("claude-code", dirs).steps.flatMap(
      (step) => step.rules?.permissionsDeny ?? [],
    );
    for (const verb of ["Read", "Edit"]) {
      assert.ok(deny.includes(`${verb}(//${config}/**)`), `${verb} ${config}`);
      assert.ok(deny.includes(`${verb}(//${state}/**)`), `${verb} ${state}`);
    }
    assert.ok(deny.includes("Read(~/.claude.json)"));
  }
  const hosts = keyRecipe("claude-code").steps.find(
    (step) => step.id === "claude-code.no-provider-hosts",
  )?.rules?.providerHosts;
  assert.ok(hosts?.includes("ai-gateway.vercel.sh"));
});

test("docs/keys.md marks every step id", async () => {
  assert.deepEqual(markers(await readFile("docs/keys.md", "utf8")), ids(HARNESSES));
});

test("docs/testing-hosts.md marks the steps of the four hosted harnesses", async () => {
  const hosted = HARNESSES.filter((harness) => harness !== "other");
  assert.deepEqual(markers(await readFile("docs/testing-hosts.md", "utf8")), ids(hosted));
});

test("docs/quick-start.md's key section marks the claude-code steps", async () => {
  const text = await readFile("docs/quick-start.md", "utf8");
  const section = /^## [^\n]*Keys[^\n]*\n([\s\S]*?)(?=^## )/m.exec(text)?.[1];
  assert.ok(section, "docs/quick-start.md has a key section");
  assert.deepEqual(markers(section), ids(["claude-code"]));
});

test("every harness has a plugin-registered step with a reconnect", () => {
  for (const harness of HARNESSES) {
    const step = keyRecipe(harness).steps.find((s) => s.id === `${harness}.plugin-registered`);
    assert.ok(step?.reconnect, `${harness} plugin-registered reconnect`);
  }
});

test("copilot-cli denies its shell the MCP config and configDir; codex drops the default excludes", () => {
  const steps = keyRecipe("copilot-cli", { configDir: "/home/a/.config/assetgrove" }).steps;
  const deny = steps.find((step) => step.id === "copilot-cli.deny-read");
  assert.deepEqual(deny?.rules?.sandboxDenyRead, [
    "~/.copilot/mcp-config.json",
    "/home/a/.config/assetgrove",
  ]);
  assert.deepEqual(deny?.settings, { "sandbox.enabled": true, "sandbox.allowBypass": false });
  const codex = keyRecipe("codex").steps;
  assert.deepEqual(codex.find((step) => step.id === "codex.shell-env-policy")?.settings, {
    "shell_environment_policy.ignore_default_excludes": false,
  });
  assert.deepEqual(codex.find((step) => step.id === "codex.plugin-registered")?.settings, {
    'plugins."<name>@<marketplace>".mcp_servers.<server>.enabled': false,
  });
});

test("an unknown harness throws", () => {
  assert.throws(() => keyRecipe("nope"), /Unknown harness/);
});

const listed = {
  keyEnvs: ["VERCEL_AI_GATEWAY_API_KEY", "TRIPO_API_KEY"],
  providerIds: ["vercel-ai-gateway", "tripo"],
};

test("every harness's first step names every listed key, has a reconnect and no key on a command line", () => {
  for (const harness of HARNESSES) {
    const { steps } = keyRecipe(harness, {}, CORE_ADAPTERS, {}, listed);
    assert.match(steps[0]!.text, /VERCEL_AI_GATEWAY_API_KEY[\s\S]*TRIPO_API_KEY/);
    assert.ok(steps[0]!.reconnect, harness);
    assert.ok(steps[0]!.text.includes(`Then: ${steps[0]!.reconnect}`));
    for (const step of steps) assert.doesNotMatch(step.text, /--env\s+\S+=|=<key>|<key>"/);
    const command = ["claude-code", "copilot-cli", "codex"].includes(harness)
      ? `keys --harness ${harness} --providers vercel-ai-gateway,tripo`
      : undefined;
    assert.equal(steps[0]!.command, command);
  }
});

test("no harness's key recipe puts a key placeholder in a command", () => {
  for (const harness of HARNESSES) {
    const text = JSON.stringify(keyRecipe(harness));
    assert.doesNotMatch(text, /<key>|=<key|api-key </, harness);
  }
});

test("a moved harness folder is the one the steps and deny rules name", () => {
  const env = { CLAUDE_CONFIG_DIR: "/home/me/alt", CODEX_HOME: "/home/me/cx" };
  // On Windows a folder without a drive is on the current one: D:/home/me/alt, in a rule //d/home/me/alt.
  const full = resolve(env.CLAUDE_CONFIG_DIR).replaceAll("\\", "/");
  const rule = full.replace(/^([A-Z]):/, (_, drive: string) => `/${drive.toLowerCase()}`);
  const claude = keyRecipe("claude-code", { env });
  const deny = claude.steps.find((step) => step.id === "claude-code.deny-read");
  assert.ok(deny?.rules?.permissionsDeny?.includes(`Read(/${rule}/.claude.json)`));
  assert.ok(deny?.rules?.sandboxDenyRead?.includes(`${full}/.claude.json`));
  assert.ok(deny!.text.includes(`In ${full}/settings.json `));
  assert.doesNotMatch(JSON.stringify(claude), /~\/\.claude/);
  const codex = JSON.stringify(keyRecipe("codex", { env }));
  assert.match(codex, /\/home\/me\/cx\/config\.toml/);
  assert.doesNotMatch(codex, /~\/\.codex/);
});
