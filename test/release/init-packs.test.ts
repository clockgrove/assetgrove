import "../fixtures/env.ts";
import { gitTarget } from "../fixtures/git.ts";
import { resetSettings, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, realpathSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { git } from "../fixtures/git.ts";
import { keyRecipe } from "../../src/keys.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const fixture = fileURLToPath(new URL("../fixtures/extension-keyed-package", import.meta.url));
const PACKAGE = "assetgrove-fixture-keyed";
after(() => resetSettings());

function cli(
  args: string[],
  cwd: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [join(root, "src", "cli.ts"), ...args],
      { cwd, env: process.env },
      (error, stdout, stderr) =>
        resolve({ code: error ? (error.code as unknown as number) : 0, stdout, stderr }),
    );
    child.stdin?.end();
  });
}

async function project(paint: Record<string, string> = {}): Promise<string> {
  const dir = gitTarget(await mkdtemp(join(realpathSync(tmpdir()), "assetgrove-initpack-")));
  cpSync(fixture, join(dir, "node_modules", PACKAGE), { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name: "a-game", private: true, dependencies: { [PACKAGE]: "1.0.0" } }),
  );
  writeSettings({
    extensions: [PACKAGE],
    providers: { paint: { adapter: "keyed:paint", ...paint } },
    routes: { still: { provider: "paint", model: "paint-1", estimatedCostUsd: 0.01 } },
  });
  return dir;
}

const initArgs = (dir: string, ...more: string[]) => [
  "init",
  "--directory",
  dir,
  "--profile-preset",
  "sprite-32",
  "--style-preset",
  "cozy-storybook",
  "--world",
  "Testland",
  "--providers",
  "keyed:paint",
  ...more,
];

test("init lists a listed pack's adapter, hosts and key recipe", async () => {
  const dir = await project();
  const result = await cli([...initArgs(dir), "--json"], dir);
  assert.equal(result.code, 0, result.stderr);
  const doc = JSON.parse(result.stdout);

  assert.deepEqual(doc.adapters, [
    {
      adapter: "keyed:paint",
      extension: "keyed",
      package: PACKAGE,
      hosts: ["api.keyed.example"],
      endpointFromSettings: false,
      keyEnv: "KEYED_API_KEY",
    },
  ]);

  // The pack's provider, with its own key variable; a pack adapter that records no account has
  // no pages or limit kinds to relay.
  const paint = doc.providers.find((p: { providerId: string }) => p.providerId === "paint");
  assert.deepEqual(
    [paint.adapter, paint.host, paint.keyEnv, paint.signUpUrl, paint.keyUrl, paint.limitKinds],
    ["keyed:paint", "api.keyed.example", "KEYED_API_KEY", null, null, null],
  );
  assert.ok(paint.routes.some((r: { operation: string }) => r.operation === "still"));

  const step = (id: string) => doc.steps.find((s: { id: string }) => s.id === id);
  assert.ok(
    step("claude-code.no-provider-hosts").rules.providerHosts.includes("api.keyed.example"),
  );
  assert.match(step("claude-code.user-scope").detail, /KEYED_API_KEY \(keyed:paint\)/);

  // One provider serves each operation it routes, so the settings need no role: none names the
  // adapter's id, which is not a provider of these settings (`paint` is).
  const { suggestedRoles, suggestedRoutes } = step("settings");
  assert.deepEqual([suggestedRoles, suggestedRoutes], [{}, {}]);
});

test("the human output lists the pack's adapter", async () => {
  const dir = await project();
  const result = await cli(initArgs(dir), dir);
  assert.equal(result.code, 0, result.stderr);
  assert.match(
    result.stdout,
    new RegExp(
      `- pack adapter keyed:paint \\(${PACKAGE}\\): hosts api.keyed.example; key KEYED_API_KEY`,
    ),
  );
});

test("init names the key variable the settings give a pack adapter", async () => {
  const dir = await project({ keyEnv: "PAINT_KEY" });
  const result = await cli([...initArgs(dir), "--json"], dir);
  assert.equal(result.code, 0, result.stderr);
  const doc = JSON.parse(result.stdout);
  assert.equal(doc.adapters[0].keyEnv, "PAINT_KEY");
  const first = doc.steps.find((s: { id: string }) => s.id === "claude-code.user-scope");
  assert.match(first.detail, /PAINT_KEY \(keyed:paint\)/);
  assert.doesNotMatch(first.detail, /KEYED_API_KEY/);

  const human = await cli(initArgs(dir), dir);
  assert.equal(human.code, 0, human.stderr);
  assert.match(human.stdout, /- pack adapter keyed:paint .*; key PAINT_KEY/);
});

test("a core-only key recipe names no pack key", () => {
  const recipe = keyRecipe("claude-code");
  assert.ok(!JSON.stringify(recipe).includes("KEYED"));
  assert.ok(!recipe.steps[0]!.text.includes("pack adapter"));
});

test("init names every listed provider's key and gives the keys command", async () => {
  const dir = await project();
  const result = await cli(
    [
      ...initArgs(dir).slice(0, -1),
      "vercel-ai-gateway,tripo",
      "--harness",
      "claude-code",
      "--json",
    ],
    dir,
  );
  assert.equal(result.code, 0, result.stderr);
  const step = JSON.parse(result.stdout).steps.find(
    (s: { id: string }) => s.id === "claude-code.user-scope",
  );
  assert.match(step.detail, /VERCEL_AI_GATEWAY_API_KEY[\s\S]*TRIPO_API_KEY/);
  // The settings' provider "paint" (adapter keyed:paint) is no adapter id, so keys would refuse it:
  // the command passes only the requested adapters, and keys adds the settings' entries itself.
  assert.equal(step.command, "keys --harness claude-code --providers vercel-ai-gateway,tripo");
});

test("doctor reports keySeen for a requested loaded pack adapter with no entry yet", async () => {
  const dir = await project();
  writeSettings({ extensions: [PACKAGE], providers: {} });
  const result = await new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
    const child = execFile(
      process.execPath,
      [join(root, "src", "cli.ts"), "doctor", "--providers", "keyed:paint", "--json"],
      { cwd: dir, env: { ...process.env, KEYED_API_KEY: "synthetic-keyed-value" } },
      (error, stdout, stderr) =>
        done({ code: error ? (error.code as unknown as number) : 0, stdout, stderr }),
    );
    child.stdin?.end();
  });
  const keys = JSON.parse(result.stdout).keys as {
    provider: string;
    keyEnv: string;
    keySeen: boolean;
  }[];
  assert.deepEqual(
    keys.map(({ provider, keyEnv, keySeen }) => ({ provider, keyEnv, keySeen })),
    [{ provider: "keyed:paint", keyEnv: "KEYED_API_KEY", keySeen: true }],
  );
  assert.ok(!result.stdout.includes("synthetic-keyed-value"));
});

test("with no provider entry, init's key step asks for a requested pack adapter's key", async () => {
  const dir = await project();
  writeSettings({ extensions: [PACKAGE], providers: {} });
  const result = await cli([...initArgs(dir), "--json"], dir);
  assert.equal(result.code, 0, result.stderr);
  const doc = JSON.parse(result.stdout);
  const first = doc.steps.find((s: { id: string }) => s.id === "claude-code.user-scope");
  assert.match(first.detail, /keys --harness claude-code --providers keyed:paint`/);
  assert.match(first.detail, /it asks for KEYED_API_KEY without echo/);
});

test("init refuses a tracked file that holds a loaded pack's key", async () => {
  const dir = await project();
  const name = ["KEYED", "API", "KEY"].join("_");
  await writeFile(join(dir, ".env"), `${name}=sk-proj-AbC123dEf456GhI789jKl0\n`);
  git(dir, ["add", "-f", ".env"]);
  const result = await cli([...initArgs(dir), "--json"], dir);
  assert.equal(result.code, 2, result.stdout);
  assert.match(result.stdout, /KEYED_API_KEY/);
});
