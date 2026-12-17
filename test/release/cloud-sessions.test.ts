/**
 * Claude cloud sessions (#1089): the gateway key kept outside the process and attached by the
 * platform's proxy (`keyAttached`), and init's and doctor's paid-runs check for a key left in the
 * session's environment.
 */
import "../fixtures/env.ts";
import { git } from "../fixtures/git.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { DEFAULT_KEY_ENV, REFUSED_VARIABLES, SDK_KEY_ENV } from "../../src/env.ts";
import { StabilityProvider } from "../../src/gateway/stability.ts";
import { TripoProvider } from "../../src/gateway/tripo.ts";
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
  for (const name of [...DEFAULT_KEY_ENV, ...SDK_KEY_ENV, ...REFUSED_VARIABLES]) delete env[name];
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

test("with keyAttached, Tripo and Stability hold no key and send no Authorization header; OpenAI and OpenRouter accept keyAttached too", async () => {
  const requests: Array<{ url: string | undefined; authorization: string | undefined }> = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url, authorization: req.headers.authorization });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ code: 0, data: { balance: 7 }, credits: 7 }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const tripo = new TripoProvider({ apiKey: "synthetic-held", keyAttached: true, baseUrl });
    assert.equal((await tripo.limitReading()).balance, 7);
    const stability = new StabilityProvider({ apiKey: undefined, keyAttached: true, baseUrl });
    assert.equal((await stability.limitReading()).balance, 7);
    assert.equal(requests.length, 2);
    for (const request of requests) assert.equal(request.authorization, undefined, request.url);
  } finally {
    server.close();
  }
  for (const adapter of ["tripo", "stability", "openai", "openrouter"]) {
    const env = {
      ...keyless(),
      ASSETGROVE_CONFIG: settingsFile({ [adapter]: { keyAttached: true } }),
    };
    const r = await cli(["settings", "show", "--json"], { env });
    assert.equal(r.code, 0, `${adapter}: ${r.stdout}`);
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

test("with no harness named, the documented cloud marker runs the paid-runs check in init and doctor, and the SDK's own key variable counts", async () => {
  const target = dir();
  git(target, ["init", "-q"]);
  const sdkKey = ["AI", "GATEWAY", "API", "KEY"].join("_");
  const env = { ...keyless(), CLAUDE_CODE_REMOTE: "true", [sdkKey]: `synthetic-${"0123456789"}` };
  const init = await cli(["init", "--directory", target, "--json"], { env });
  assert.equal(init.code, 0, init.stdout);
  const initJson = JSON.parse(init.stdout);
  // init infers the harness as doctor does, so its key steps are the cloud ones (#1141).
  assert.deepEqual(initJson.harness, { id: "claude-code-cloud", source: "environment" });
  const steps = initJson.steps as Array<{ id: string; status: string; detail: string }>;
  assert.ok(steps.some((s) => s.id === "claude-code-cloud.mcp-server"));
  const step = steps.find((s) => s.id === "paid-runs")!;
  assert.equal(step.status, "refused");
  assert.match(
    step.detail,
    new RegExp(`${sdkKey}.*CLAUDE_CODE_REMOTE=true|CLAUDE_CODE_REMOTE=true.*${sdkKey}`),
  );

  const doctor = JSON.parse(
    (await cli(["doctor", "--target", target, "--offline", "--json"], { env })).stdout,
  );
  assert.deepEqual(doctor.harness, { id: "claude-code-cloud", source: "environment" });
  assert.equal(doctor.paidRuns[0].status, "refused");

  // Outside a marked session, with no cloud harness named, there is no paid-runs check.
  const local = { ...keyless(), [sdkKey]: "synthetic" };
  const plain = JSON.parse(
    (await cli(["doctor", "--target", target, "--offline", "--json"], { env: local })).stdout,
  );
  assert.deepEqual(plain.paidRuns, []);
});

test("init's cloud key steps name the secret before the plugin, allow every provider's host and pin the server in .mcp.json", async () => {
  const target = dir();
  git(target, ["init", "-q"]);
  const r = await cli(
    ["init", "--directory", target, "--providers", "vercel-ai-gateway,tripo,elevenlabs", "--json"],
    { env: { ...keyless(), CLAUDE_CODE_REMOTE: "true" } },
  );
  assert.equal(r.code, 0, r.stdout);
  const json = JSON.parse(r.stdout) as {
    providers: Array<{ providerId: string; host: string | null; hosts: string[] }>;
    steps: Array<{
      id: string;
      detail: string;
      rules?: { allowedHosts?: string[] };
      projectFile?: unknown;
    }>;
  };
  const ids = json.steps.map((s) => s.id);
  const at = (id: string) => ids.indexOf(`claude-code-cloud.${id}`);
  assert.ok(at("network-secret") < at("plugin-registered"));
  // The server is registered last of the key steps, before settings and any confirmation.
  assert.ok(at("mcp-server") < ids.indexOf("settings"));
  const hosts = json.providers.flatMap((p) => p.hosts);
  assert.deepEqual(json.steps[at("allowed-hosts")]!.rules?.allowedHosts, hosts);
  // Tripo's model downloads come from its storage host, not its API (#1145).
  assert.deepEqual(json.providers.find((p) => p.providerId === "tripo")?.hosts, [
    "api.tripo3d.ai",
    "tripo-data.rg1.data.tripo3d.com",
  ]);
  // The gateway's and Tripo's keys can be attached; ElevenLabs' (not Bearer) is named as not.
  const secret = json.steps[at("network-secret")]!.detail;
  assert.match(secret, /ai-gateway\.vercel\.sh \(vercel-ai-gateway\)/);
  assert.match(secret, /api\.tripo3d\.ai \(tripo\)/);
  assert.match(secret, /elevenlabs cannot run with an attached key/);
  const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
  assert.deepEqual(json.steps[at("mcp-server")]!.projectFile, {
    path: ".mcp.json",
    json: {
      mcpServers: {
        assetgrove: {
          command: "npx",
          args: ["-y", "-p", `@clockgrove/assetgrove@${version}`, "assetgrove", "mcp"],
        },
      },
    },
  });
});
