/**
 * Claude cloud sessions (#1089): the gateway key kept outside the process and attached by the
 * platform's proxy (`keyAttached`), and init's paid-runs step for a key left in the session's
 * environment.
 */
import "../fixtures/env.ts";
import { git } from "../fixtures/git.ts";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { DEFAULT_KEY_ENV, REFUSED_VARIABLES } from "../../src/env.ts";
import { cli } from "../../src/testing/cli.ts";

const temporary: string[] = [];
after(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

function dir(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-cloud-")));
  temporary.push(path);
  return path;
}

/** This process's environment without any key variable or refused variable. */
function keyless(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of [...DEFAULT_KEY_ENV, ...REFUSED_VARIABLES]) delete env[name];
  return env;
}

function settingsFile(providers: object): string {
  const home = dir();
  const path = join(home, "settings.json");
  writeFileSync(
    path,
    JSON.stringify({ format: "assetgrove-settings/2", stateDir: join(home, "state"), providers }),
  );
  return path;
}

test("with keyAttached the gateway runs with no key in its environment and sends no Authorization header", async () => {
  const requests: Array<{ url: string | undefined; authorization: string | undefined }> = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url, authorization: req.headers.authorization });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ balance: "4", total_used: "0" }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const { port } = server.address() as AddressInfo;
    const env = {
      ...keyless(),
      ASSETGROVE_CONFIG: settingsFile({
        "vercel-ai-gateway": {
          baseURL: `http://127.0.0.1:${port}/v4/ai`,
          keyAttached: true,
          limit: { kind: "prepaid", usd: 5 },
        },
      }),
    };
    const checked = await cli(["spend", "check", "--json"], { env });
    assert.equal(checked.code, 0, checked.stdout);
    assert.ok(requests.length > 0, "the gateway was not called");
    for (const request of requests) assert.equal(request.authorization, undefined, request.url);

    const shown = JSON.parse((await cli(["settings", "show", "--json"], { env })).stdout);
    assert.equal(shown.settings.providers["vercel-ai-gateway"].keyPresent, true);
  } finally {
    server.close();
  }
});

test("keyAttached is refused beside keyEnv and on an adapter that cannot run with an attached key", async () => {
  for (const providers of [
    { "vercel-ai-gateway": { keyAttached: true, keyEnv: "MY_GATEWAY_KEY" } },
    { anthropic: { keyAttached: true } },
  ]) {
    const env = { ...keyless(), ASSETGROVE_CONFIG: settingsFile(providers) };
    const r = await cli(["settings", "show", "--json"], { env });
    assert.equal(r.code, 2, r.stdout);
    assert.equal(JSON.parse(r.stdout).error.code, "settings_invalid");
  }
});

test("init --harness claude-code-cloud puts the key budget first and refuses paid runs while a key is in the session's environment", async () => {
  const run = async (extra: Record<string, string>) => {
    const target = dir();
    git(target, ["init", "-q"]);
    const r = await cli(
      ["init", "--directory", target, "--harness", "claude-code-cloud", "--json"],
      { env: { ...keyless(), ...extra } },
    );
    assert.equal(r.code, 0, r.stdout);
    const steps: Array<{ id: string; status: string; detail: string }> = JSON.parse(r.stdout).steps;
    // The key's own budget, the bound across sessions, comes before any other key step.
    const ids = steps.map((s) => s.id).filter((id) => id.startsWith("claude-code-cloud."));
    assert.equal(ids[0], "claude-code-cloud.key-budget");
    return steps.find((s) => s.id === "paid-runs")!;
  };
  const key = ["VERCEL", "AI", "GATEWAY", "API", "KEY"].join("_");
  const seen = await run({ [key]: `agk-synthetic-${"0123456789abcdef"}` });
  assert.equal(seen.status, "refused");
  assert.match(seen.detail, new RegExp(key));
  assert.equal((await run({})).status, "notice");
});
