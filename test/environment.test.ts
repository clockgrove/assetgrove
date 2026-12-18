import "./fixtures/env.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { shelterSpec, syntheticWorld, writeStyleBible } from "./fixtures/synthetic.ts";
import { Client } from "@modelcontextprotocol/client";
import {
  bindingOf,
  checkEnvironment,
  currentBinding,
  DEFAULT_KEY_ENV,
  SDK_KEY_ENV,
  envUses,
  REFUSED_VARIABLES,
  refusedVariables,
  SettingsError,
} from "../src/env.ts";
import { createRunContext } from "../src/commands/context.ts";
import { runCommand } from "../src/commands/runner.ts";
import { defineCommand } from "../src/commands/types.ts";
import { CORE_ADAPTERS } from "../src/providers/adapter.ts";
import type { ProviderAdapter } from "../src/providers/adapter.ts";
import { ProviderSet } from "../src/providers/set.ts";
import { buildWorkPlan, jobsOf } from "../src/runs/plan.ts";
import type { AllowedVariable, Env } from "../src/env.ts";
import { settingsPath } from "../src/settings.ts";
import { checkChange } from "../src/settings-write.ts";
import { cli } from "../src/testing/index.ts";
import { connectMcp } from "../src/testing/mcp.ts";

const refused = (error: unknown) => {
  assert.ok(error instanceof SettingsError, String(error));
  assert.equal(error.code, "settings_invalid");
  return true;
};

/** A certificate file of fresh random bytes, and its sha256. */
function caFile(): { path: string; sha256: string } {
  const path = join(mkdtempSync(join(tmpdir(), "assetgrove-environment-ca-")), "ca.pem");
  const bytes = randomBytes(64);
  writeFileSync(path, bytes);
  return { path, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** What a confirmed allowance writes for each refused variable set in `env`: its value now. */
const allowing = (env: Env): AllowedVariable[] =>
  refusedVariables([], env).map((name) => currentBinding(name, env)!);

for (const name of [
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_SYSTEM_CA",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "NODE_USE_ENV_PROXY",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "https_proxy",
  "ALL_PROXY",
  "all_proxy",
  "ANTHROPIC_BASE_URL",
  "OPENAI_BASE_URL",
]) {
  test(`checkEnvironment refuses ${name} unless environment.allow binds it to its value`, () => {
    const value = name === "NODE_EXTRA_CA_CERTS" ? caFile().path : "http://proxy.example:3128";
    const env = { [name]: value, PATH: "/usr/bin" };
    assert.throws(() => checkEnvironment([], env), refused);
    assert.throws(() => checkEnvironment([], env), new RegExp(name, "i"));
    assert.doesNotThrow(() => checkEnvironment(allowing(env), env));
  });
}

test("an allowance binds the value a person saw: a different proxy, port or certificate is refused again", () => {
  const ca = caFile();
  const env = { HTTPS_PROXY: "http://user:secret@proxy.example:3128/?token=x" };
  const allow = allowing(env);
  // The credentials and query are never shown or written.
  assert.deepEqual(allow, [{ name: "HTTPS_PROXY", value: "http://proxy.example:3128" }]);
  assert.deepEqual(refusedVariables(allow, { HTTPS_PROXY: "http://proxy.example:3128" }), []);
  for (const other of ["http://proxy.example:3129", "http://elsewhere.example:3128"])
    assert.deepEqual(refusedVariables(allow, { HTTPS_PROXY: other }), ["HTTPS_PROXY"]);

  const certified = allowing({ NODE_EXTRA_CA_CERTS: ca.path });
  assert.deepEqual(certified, [{ name: "NODE_EXTRA_CA_CERTS", value: ca.path, sha256: ca.sha256 }]);
  writeFileSync(ca.path, randomBytes(64));
  assert.deepEqual(refusedVariables(certified, { NODE_EXTRA_CA_CERTS: ca.path }), [
    "NODE_EXTRA_CA_CERTS",
  ]);
  // A secret is bound by its digest alone.
  const secret = bindingOf("AWS_SECRET_ACCESS_KEY", `synthetic-${randomBytes(8).toString("hex")}`);
  assert.equal(secret?.value, undefined);
  assert.match(secret?.sha256 ?? "", /^[0-9a-f]{64}$/);
});

test("a proxy without a scheme and a host is never bound: its port would be lost, and a digest shows the person nothing", () => {
  for (const raw of ["localhost:3128", "localhost:9999", "not a url"]) {
    assert.equal(bindingOf("HTTPS_PROXY", raw), undefined, raw);
    const env = { HTTPS_PROXY: raw };
    assert.throws(
      () => checkEnvironment([], env),
      (error: Error) =>
        /HTTPS_PROXY is not a URL with a scheme and a host; set it as http:\/\/<host>:<port>/.test(
          error.message,
        ) && !error.message.includes(raw),
    );
    assert.throws(
      () =>
        checkChange(
          { allowEnvironment: [{ name: "HTTPS_PROXY" }] },
          {
            providers: { "vercel-ai-gateway": {} },
            stateDir: tmpdir(),
            environment: { allow: [] },
            search: undefined,
          },
          { env: { ...env, ...HELD_KEY } },
        ),
      /cannot be allowed: HTTPS_PROXY is not a URL with a scheme and a host/,
    );
  }
  assert.deepEqual(bindingOf("HTTPS_PROXY", "http://localhost:3128"), {
    name: "HTTPS_PROXY",
    value: "http://localhost",
  });
});

test("a loopback proxy is allowed with any port, only beside a bound certificate", () => {
  const ca = caFile();
  const at = (port: number): Env => ({
    HTTPS_PROXY: `http://127.0.0.1:${port}`,
    https_proxy: `http://127.0.0.1:${port}`,
    NODE_EXTRA_CA_CERTS: ca.path,
  });
  const allow = allowing(at(40001));
  assert.deepEqual(
    allow.find((entry) => entry.name === "HTTPS_PROXY"),
    { name: "HTTPS_PROXY", value: "http://127.0.0.1" },
  );
  assert.deepEqual(refusedVariables(allow, at(40002)), []);
  const withoutCa = allow.filter((entry) => entry.name !== "NODE_EXTRA_CA_CERTS");
  assert.deepEqual(refusedVariables(withoutCa, { HTTPS_PROXY: "http://127.0.0.1:40002" }), [
    "HTTPS_PROXY",
  ]);
  // The two spellings must agree.
  assert.deepEqual(refusedVariables(allow, { ...at(40002), https_proxy: "http://10.0.0.1:1" }), [
    "HTTPS_PROXY",
  ]);
  writeFileSync(ca.path, randomBytes(64));
  assert.deepEqual(refusedVariables(allow, at(40002)), ["NODE_EXTRA_CA_CERTS", "HTTPS_PROXY"]);
});

test("checkEnvironment passes a clean environment and ignores empty values", () => {
  assert.doesNotThrow(() => checkEnvironment([], { PATH: "/usr/bin", HTTPS_PROXY: "" }));
});

test("a variable set in both spellings is reported once", () => {
  const env = { HTTPS_PROXY: "http://proxy:3128", https_proxy: "http://proxy:3128" };
  assert.deepEqual(refusedVariables([], env), ["HTTPS_PROXY"]);
});

test("allowing one variable does not allow another", () => {
  const env = { HTTPS_PROXY: "http://proxy:3128", NODE_EXTRA_CA_CERTS: caFile().path };
  const allow = [bindingOf("HTTPS_PROXY", env.HTTPS_PROXY)!];
  assert.deepEqual(refusedVariables(allow, env), ["NODE_EXTRA_CA_CERTS"]);
  assert.throws(() => checkEnvironment(allow, env), refused);
});

/** This process's environment without a model key or any proxy or TLS variable. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of [...REFUSED_VARIABLES, ...DEFAULT_KEY_ENV, ...SDK_KEY_ENV, "NO_PROXY"]) {
    delete env[name];
    delete env[name.toLowerCase()];
  }
  return env;
}

/** A synthetic gateway key in the environment: a key this process holds, which a proxy could redirect. */
const HELD_KEY = { VERCEL_AI_GATEWAY_API_KEY: `agk-synthetic-${"0123456789abcdef"}` };

/** A settings file outside every repository, allowing the given variables. */
async function settings(allow: AllowedVariable[], search?: object): Promise<string> {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-environment-")));
  const path = join(dir, "settings.json");
  await writeFile(
    path,
    JSON.stringify({
      format: "assetgrove-settings/2",
      providers: { "vercel-ai-gateway": {} },
      environment: { allow },
      caps: { runUsd: 20, dailyUsd: 100 },
      ...(search && { search }),
    }),
  );
  return path;
}

async function stageArgs(): Promise<string[]> {
  const world = await syntheticWorld();
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  return ["stage", "--spec", spec, "--bible", bible, "--profile", profile, "--dry-run", "--json"];
}

test("the server starts with HTTPS_PROXY set and not allowed; a command that sends a key exits 2 settings_invalid naming the one step, and a dry run runs with it as a notice", async () => {
  const env: NodeJS.ProcessEnv = {
    ...cleanEnv(),
    ...HELD_KEY,
    HTTPS_PROXY: "http://proxy.invalid:3128",
    ASSETGROVE_CONFIG: await settings([]),
  };
  const server = await cli(["mcp"], { env, process: true });
  assert.equal(server.code, 0, server.stderr);
  assert.equal(server.stdout, "");

  // A dry run sends no key (#1140): its forecast comes with the refusal as a notice.
  const dry = await cli(await stageArgs(), { env });
  assert.equal(dry.code, 0, dry.stdout);
  const forecast = JSON.parse(dry.stdout) as {
    dryRun: boolean;
    forecastUsd: number;
    environment: { refused: string[]; notice: string; fix: { arguments: unknown } };
  };
  assert.equal(forecast.dryRun, true);
  assert.equal(typeof forecast.forecastUsd, "number");
  assert.deepEqual(forecast.environment.refused, ["HTTPS_PROXY"]);
  assert.deepEqual(forecast.environment.fix.arguments, { allowEnvironment: ["HTTPS_PROXY"] });
  assert.match(forecast.environment.notice, /HTTPS_PROXY=http:\/\/proxy\.invalid:3128 is set/);

  const paid = await cli(["spend", "check", "--json"], { env });
  assert.equal(paid.code, 2, paid.stderr);
  const document = JSON.parse(paid.stdout) as {
    ok: boolean;
    error: { code: string; fix: { tool: string; arguments: unknown } };
  };
  assert.equal(document.ok, false);
  assert.equal(document.error.code, "settings_invalid");
  assert.equal(document.error.fix.tool, "settings_change");
  assert.deepEqual(document.error.fix.arguments, { allowEnvironment: ["HTTPS_PROXY"] });
  assert.match(paid.stdout, /HTTPS_PROXY=http:\/\/proxy\.invalid:3128 is set/);

  // A free command is not refused.
  const free = await cli(["ops", "--json"], { env });
  assert.equal(free.code, 0, free.stderr);
});

test("behind a loopback proxy with its certificate, one accepted form allows the values it shows: the refusal's fix writes them to environment.allow and the next call proceeds", async () => {
  const home = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-environment-cloud-")));
  const ca = caFile();
  const env: NodeJS.ProcessEnv = {
    ...cleanEnv(),
    ...HELD_KEY,
    HTTPS_PROXY: "http://127.0.0.1:9",
    HTTP_PROXY: "http://127.0.0.1:9",
    NODE_EXTRA_CA_CERTS: ca.path,
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_STATE_HOME: join(home, "state"),
    APPDATA: join(home, "config"),
    LOCALAPPDATA: join(home, "state"),
  };
  delete env["ASSETGROVE_CONFIG"];
  // A gateway entry whose key is in the environment: the proxy could redirect it.
  mkdirSync(dirname(settingsPath(env)), { recursive: true });
  writeFileSync(
    settingsPath(env),
    JSON.stringify({ format: "assetgrove-settings/2", providers: { "vercel-ai-gateway": {} } }),
  );
  const forms: unknown[] = [];
  const client = new Client(
    { name: "environment-test", version: "0" },
    { capabilities: { elicitation: { form: {} } } },
  );
  client.setRequestHandler("elicitation/create", (request) => {
    forms.push(request.params);
    const properties = (request.params as { requestedSchema: { properties: object } })
      .requestedSchema.properties as Record<string, { default?: unknown }>;
    const content = Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, v.default]));
    return { action: "accept", content } as never;
  });
  await connectMcp(client, { env });
  try {
    // biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
    const call = async (name: string, args: object): Promise<any> =>
      (await client.callTool({ name, arguments: { ...args } })).structuredContent;
    const refused = await call("spend", { action: "check" });
    assert.equal(refused.error.code, "settings_invalid");
    const allow = ["NODE_EXTRA_CA_CERTS", "HTTP_PROXY", "HTTPS_PROXY"];
    assert.deepEqual(refused.error.fix.arguments, { allowEnvironment: allow });

    // Only what is refused here can be allowed: not another variable, nor a refused one unset.
    for (const name of ["PATH", "AWS_REGION", "OPENAI_BASE_URL"]) {
      const other = await call("settings_change", { allowEnvironment: [name] });
      assert.equal(other.error.code, "invalid_input", name);
    }
    // A loopback proxy alone, without its certificate, stays refused.
    const alone = await call("settings_change", { allowEnvironment: ["HTTPS_PROXY"] });
    assert.equal(alone.error.code, "invalid_input");
    assert.match(alone.error.message, /NODE_EXTRA_CA_CERTS/);
    assert.equal(forms.length, 0);

    const written = await call(refused.error.fix.tool, refused.error.fix.arguments);
    assert.equal(written.exitCode, 0, JSON.stringify(written.error));
    assert.deepEqual(written.written, ["environment.allow"]);
    assert.equal(forms.length, 1);
    const shown = JSON.stringify(forms[0]);
    // The form names each value in plain words: the proxy's host, the certificate's file name.
    for (const words of [
      "HTTPS_PROXY = 127.0.0.1 (any port)",
      `NODE_EXTRA_CA_CERTS = ${basename(ca.path)}`,
    ])
      assert.ok(shown.includes(words), words);
    assert.ok(!shown.includes(ca.sha256) && !shown.includes(ca.path), shown);
    const file = JSON.parse(await readFile(settingsPath(env), "utf8"));
    assert.deepEqual(file.environment.allow, [
      { name: "NODE_EXTRA_CA_CERTS", value: ca.path, sha256: ca.sha256 },
      { name: "HTTP_PROXY", value: "http://127.0.0.1" },
      { name: "HTTPS_PROXY", value: "http://127.0.0.1" },
    ]);
    assert.equal(file.confirmedBy["environment.allow"].method, "elicitation");

    const allowed = await call("spend", { action: "check" });
    assert.notEqual(allowed.error?.code, "settings_invalid", JSON.stringify(allowed.error));
  } finally {
    await client.close();
  }
});

test("server start and a paid CLI command proceed when environment.allow binds HTTPS_PROXY to its value", async () => {
  const env: NodeJS.ProcessEnv = {
    ...cleanEnv(),
    ...HELD_KEY,
    HTTPS_PROXY: "http://proxy.invalid:3128",
    ASSETGROVE_CONFIG: await settings([
      { name: "HTTPS_PROXY", value: "http://proxy.invalid:3128" },
    ]),
  };
  const server = await cli(["mcp"], { env, process: true });
  assert.equal(server.code, 0, server.stderr);

  const paid = await cli(await stageArgs(), { env });
  assert.equal(paid.code, 0, paid.stderr);
  const document = JSON.parse(paid.stdout) as { ok: boolean; environment?: unknown };
  assert.equal(document.ok, true);
  assert.equal(document.environment, undefined);
});

/**
 * A loopback proxy that records each CONNECT's host and port and refuses it: enough to see a
 * request reach the proxy without a certificate for the host it names.
 */
async function connectProxy(): Promise<{ url: string; seen: string[]; close: () => void }> {
  const seen: string[] = [];
  const proxy = createServer((_req, res) => res.writeHead(405).end());
  proxy.on("connect", (req, socket) => {
    seen.push(req.url ?? "");
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  const { port } = proxy.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, seen, close: () => proxy.close() };
}

test("with keyAttached only, an unallowed HTTPS_PROXY is not refused and carries the provider's requests without NODE_USE_ENV_PROXY; a held key brings the refusal back", async () => {
  const proxy = await connectProxy();
  try {
    const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-environment-route-")));
    const path = join(dir, "settings.json");
    const write = (allow: AllowedVariable[], more: object = {}) =>
      writeFile(
        path,
        JSON.stringify({
          format: "assetgrove-settings/2",
          stateDir: join(dir, "state"),
          providers: {
            "vercel-ai-gateway": {
              keyAttached: true,
              baseURL: "https://gateway.invalid/v1/ai",
              limit: { kind: "prepaid", usd: 5 },
            },
            ...more,
          },
          environment: { allow },
        }),
      );
    const env: NodeJS.ProcessEnv = { ...cleanEnv(), ASSETGROVE_CONFIG: path };
    delete env["NODE_USE_ENV_PROXY"];
    const route = async () => {
      const doctor = await cli(["doctor", "--offline", "--json"], { env });
      const document = JSON.parse(doctor.stdout) as {
        prerequisites: { id: string; status: string; fix: string | null }[];
        ready: { now: boolean; blocking: string[] };
      };
      return {
        prerequisite: document.prerequisites.find((p) => p.id === "key-route:vercel-ai-gateway"),
        ready: document.ready,
      };
    };

    // No proxy set: no one attaches the key, so doctor is not ready.
    await write([]);
    const none = await route();
    assert.equal(none.prerequisite?.status, "missing");
    assert.ok(none.ready.blocking.includes("key-route:vercel-ai-gateway"));
    assert.equal(none.ready.now, false);

    // A loopback proxy and its certificate, as in a Claude cloud session, with no environment.allow:
    // the process holds no key, so nothing is refused, and the gateway's credits reading reaches
    // the proxy, which attaches the key.
    env["HTTPS_PROXY"] = proxy.url;
    env["NODE_EXTRA_CA_CERTS"] = caFile().path;
    const routed = await route();
    assert.equal(routed.prerequisite?.status, "ok");
    assert.ok(!routed.ready.blocking.includes("key-route:vercel-ai-gateway"));
    const checked = await cli(["spend", "check", "--json"], { env });
    assert.notEqual(JSON.parse(checked.stdout).error?.code, "settings_invalid", checked.stdout);
    assert.deepEqual(proxy.seen, ["gateway.invalid:443"]);

    // NO_PROXY naming the provider's domain sends it direct, as undici does: doctor says so.
    env["NO_PROXY"] = "localhost,.invalid";
    const bypassed = await route();
    assert.equal(bypassed.prerequisite?.status, "missing");
    assert.match(bypassed.prerequisite?.fix ?? "", /NO_PROXY/);
    delete env["NO_PROXY"];

    // A second provider whose key is in the environment: the proxy could redirect it, so it is
    // refused until allowed, doctor names the allowance, and requests go direct again.
    env["TRIPO_API_KEY"] = `synthetic-${"0123456789"}`;
    await write([], { tripo: { limit: { kind: "prepaid", usd: 5 } } });
    const refusedRoute = await route();
    assert.equal(refusedRoute.prerequisite?.status, "missing");
    assert.equal(
      refusedRoute.prerequisite?.fix,
      "assetgrove settings change --allow-environment NODE_EXTRA_CA_CERTS --allow-environment HTTPS_PROXY",
    );
    const refusedCheck = await cli(["spend", "check", "--json"], { env });
    assert.equal(JSON.parse(refusedCheck.stdout).error.code, "settings_invalid");
    assert.deepEqual(proxy.seen, ["gateway.invalid:443"]);

    // Allowed: routed again.
    await write(allowing(env), { tripo: { limit: { kind: "prepaid", usd: 5 } } });
    assert.equal((await route()).prerequisite?.status, "ok");
  } finally {
    proxy.close();
  }
});

test("a dry run whose plan step reads an account with a held key still refuses through the runner, before the read", async () => {
  // A paid command whose dry run builds its plan: one audio job routed to ElevenLabs, whose plan
  // step reads the account's tier with the key.
  const spec = defineCommand<{ dryRun?: boolean }>({
    name: "sound",
    tool: null,
    summary: "a synthetic paid audio command",
    details: "",
    input: {
      type: "object",
      properties: { dryRun: { type: "boolean", description: "dry run" } },
      additionalProperties: false,
    },
    effect: { readOnly: false, spends: "always", writes: "runs" },
    async run(_args, ctx) {
      const set = ProviderSet.fromSettings(ctx.settings, { ...(ctx.env && { env: ctx.env }) });
      const calls = [
        { operation: "audio", model: set.routes["audio"]!.model, estimatedCostUsd: 0.06 },
      ];
      await buildWorkPlan(
        { name: "sound", input: { type: "object", properties: {}, additionalProperties: false } },
        {},
        {
          inputs: [],
          jobs: jobsOf(calls, set.routes),
          capUsd: 1,
          paid: true,
          providers: set,
          candidates: 1,
        },
      );
      return { exitCode: 0, fields: {}, human: "planned" };
    },
  });
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-environment-account-")));
  const path = join(dir, "settings.json");
  await writeFile(
    path,
    JSON.stringify({
      format: "assetgrove-settings/2",
      stateDir: join(dir, "state"),
      providers: { elevenlabs: { limit: { kind: "key-budget", usd: 5 } } },
      roles: { audio: { provider: "elevenlabs", model: "eleven_text_to_sound_v3" } },
    }),
  );
  const reads: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    reads.push(new URL(new Request(input, init).url).pathname);
    return new Response("{}", { status: 500 });
  }) as typeof fetch;
  try {
    const run = async (extra: Env) => {
      const env = {
        ...cleanEnv(),
        ELEVENLABS_API_KEY: "synthetic-el",
        ASSETGROVE_CONFIG: path,
        ...extra,
      };
      const ctx = await createRunContext({ log: () => {}, env });
      return runCommand(spec, { dryRun: true }, ctx);
    };
    const refusedRun = await run({ HTTPS_PROXY: "http://proxy.invalid:3128" });
    assert.equal(refusedRun.error?.code, "settings_invalid", JSON.stringify(refusedRun));
    assert.deepEqual(reads, [], "the account was read with the environment refused");
    // Without the proxy the same dry run reads the account.
    await run({});
    assert.deepEqual(reads, ["/v1/user/subscription"]);
  } finally {
    globalThis.fetch = original;
  }
});

test("spend check and spend reconcile refuse a refused environment before any provider call; settings check reports it and reads nothing", async () => {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ balance: "4", total_used: "0" }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const { port } = server.address() as AddressInfo;
    const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-environment-reading-")));
    const path = join(dir, "settings.json");
    const write = (allow: AllowedVariable[]) =>
      writeFile(
        path,
        JSON.stringify({
          format: "assetgrove-settings/2",
          stateDir: join(dir, "state"),
          providers: {
            loop: {
              adapter: "vercel-ai-gateway",
              baseURL: `http://127.0.0.1:${port}/v1/ai`,
              limit: { kind: "prepaid", usd: 5 },
            },
          },
          environment: { allow },
        }),
      );
    await write([]);
    const env: NodeJS.ProcessEnv = {
      ...cleanEnv(),
      ASSETGROVE_CONFIG: path,
      VERCEL_AI_GATEWAY_API_KEY: `agk-synthetic-${"0123456789abcdef"}`,
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
      HTTPS_PROXY: "http://proxy.invalid:9",
    };
    for (const args of [
      ["spend", "check", "--json"],
      ["spend", "reconcile", "--json"],
    ]) {
      const r = await cli(args, { env });
      assert.equal(r.code, 2, `${args.join(" ")}: ${r.stdout}`);
      assert.equal(JSON.parse(r.stdout).error.code, "settings_invalid");
    }
    const checked = await cli(["settings", "check", "--json"], { env });
    const document = JSON.parse(checked.stdout) as {
      environment: { refused: string[] };
      providers: { limit: { verified: boolean; reading: unknown; note?: string } }[];
    };
    assert.deepEqual(document.environment.refused, ["NODE_TLS_REJECT_UNAUTHORIZED", "HTTPS_PROXY"]);
    assert.equal(document.providers[0]!.limit.reading, null);
    assert.match(document.providers[0]!.limit.note ?? "", /environment is refused/);
    assert.deepEqual(requests, [], "a provider was called with the environment refused");

    // Allowed, the same reading reaches the endpoint.
    await write(allowing(env));
    const allowed = await cli(["spend", "check", "--json"], { env });
    assert.equal(allowed.code, 0, allowed.stdout);
    assert.ok(requests.length > 0);
  } finally {
    server.close();
  }
});

const s3Search = {
  store: {
    uri: "s3://synthetic-bucket/index",
    credentialsEnv: { accessKeyId: "SYNTHETIC_ID", secretAccessKey: "SYNTHETIC_SECRET" },
  },
};

test("an AWS variable that can redirect index data is refused with an s3 store unless environment.allow lists it", async () => {
  for (const [name, value] of [
    ["AWS_ENDPOINT_URL", "https://store.example"],
    ["AWS_PROFILE", "synthetic"],
  ] as const) {
    const env: NodeJS.ProcessEnv = {
      ...cleanEnv(),
      [name]: value,
      ASSETGROVE_CONFIG: await settings([], s3Search),
    };
    const refused = await cli(await stageArgs(), { env });
    assert.equal(refused.code, 2, refused.stderr);
    assert.equal(JSON.parse(refused.stdout).error.code, "settings_invalid");
    assert.match(refused.stdout, new RegExp(`${name}\\b[^,]* is set`));

    const unconfigured = await cli(await stageArgs(), {
      env: { ...env, ASSETGROVE_CONFIG: await settings([]) },
    });
    assert.equal(unconfigured.code, 0, unconfigured.stderr);

    const allowed = await cli(await stageArgs(), {
      env: { ...env, ASSETGROVE_CONFIG: await settings([bindingOf(name, value)!], s3Search) },
    });
    assert.equal(allowed.code, 0, allowed.stderr);
  }
});

test("a gs:// or az:// store refuses an unallowed proxy with no key held: its index data and credentials could be redirected", async () => {
  for (const store of [
    { uri: "gs://synthetic-bucket/index", credentialsEnv: { serviceAccountKey: "SYNTHETIC_SA" } },
    {
      uri: "az://synthetic-container/index",
      credentialsEnv: { accountName: "SYNTHETIC_ACCOUNT", accountKey: "SYNTHETIC_KEY" },
    },
  ]) {
    const env: NodeJS.ProcessEnv = {
      ...cleanEnv(),
      HTTPS_PROXY: "http://proxy.invalid:3128",
      ASSETGROVE_CONFIG: await settings([], { store }),
    };
    const dry = await cli(await stageArgs(), { env });
    assert.equal(dry.code, 2, `${store.uri}: ${dry.stdout}`);
    assert.equal(JSON.parse(dry.stdout).error.code, "settings_invalid");
  }
});

test("an allowance is checked against the adapters the context loaded: a pack provider's held key makes the proxy refusable", () => {
  const keyed = {
    id: "keyed:paint",
    capabilities: ["image"],
    fixedHosts: ["api.keyed.example"],
    endpointFromSettings: false,
    defaultKeyEnv: "KEYED_API_KEY",
    create: () => {
      throw new Error("never made");
    },
  } as unknown as ProviderAdapter;
  const env = { HTTPS_PROXY: "http://proxy.example:3128", KEYED_API_KEY: "synthetic-keyed" };
  const settingsOf = {
    providers: { mine: { adapter: "keyed:paint" } },
    stateDir: tmpdir(),
    environment: { allow: [] },
    search: undefined,
  };
  const change = { allowEnvironment: [bindingOf("HTTPS_PROXY", env.HTTPS_PROXY)!] };
  assert.throws(() => checkChange(change, settingsOf, { env }), /not refused here/);
  assert.doesNotThrow(() =>
    checkChange(change, settingsOf, { env, adapters: [...CORE_ADAPTERS, keyed] }),
  );
});

const uses = (
  uri: string | undefined,
  providers: Record<string, { adapter?: string }>,
  keysHeld = true,
) =>
  envUses(
    {
      providers,
      ...(uri && { search: { store: { uri } } }),
    } as unknown as Parameters<typeof envUses>[0],
    keysHeld,
  );

test("AWS variables are refused only with an s3:// search store", () => {
  for (const name of ["AWS_REGION", "AWS_PROFILE", "AWS_ACCESS_KEY_ID"]) {
    const env = { [name]: "synthetic" };
    assert.deepEqual(refusedVariables([], env, uses(undefined, {})), []);
    assert.deepEqual(refusedVariables([], env, uses("gs://bucket/index", {})), []);
    assert.deepEqual(refusedVariables([], env, uses("s3://bucket/index", {})), [name]);
    assert.deepEqual(
      refusedVariables([bindingOf(name, "synthetic")!], env, uses("s3://bucket/index", {})),
      [],
    );
    assert.deepEqual(refusedVariables([], env), [name], "no uses fails closed");
  }
});

test("a base URL variable is refused only with its adapter configured", () => {
  const anthropic = { ANTHROPIC_BASE_URL: "http://x" };
  const openai = { OPENAI_BASE_URL: "http://x" };
  const gateway = { "vercel-ai-gateway": {} };
  assert.deepEqual(refusedVariables([], anthropic, uses(undefined, gateway)), []);
  assert.deepEqual(refusedVariables([], anthropic, uses(undefined, { anthropic: {} })), [
    "ANTHROPIC_BASE_URL",
  ]);
  assert.deepEqual(
    refusedVariables([], anthropic, uses(undefined, { mine: { adapter: "anthropic" } })),
    ["ANTHROPIC_BASE_URL"],
  );
  assert.deepEqual(refusedVariables([], openai, uses(undefined, gateway)), []);
  assert.deepEqual(refusedVariables([], openai, uses(undefined, { openai: {} })), [
    "OPENAI_BASE_URL",
  ]);
  assert.deepEqual(refusedVariables([], anthropic, uses(undefined, { openai: {} })), []);
});

test("TLS and proxy variables are refused whatever is configured while a key is held or the store is s3://, and only then", () => {
  const env = { HTTPS_PROXY: "http://p", NODE_EXTRA_CA_CERTS: "/ca.pem" };
  const both = ["NODE_EXTRA_CA_CERTS", "HTTPS_PROXY"];
  assert.deepEqual(refusedVariables([], env, uses(undefined, {})), both);
  for (const uri of ["s3://bucket/index", "gs://bucket/index", "az://container/index"])
    assert.deepEqual(refusedVariables([], env, uses(uri, {}, false)), both, uri);
  assert.deepEqual(refusedVariables([], env, uses(undefined, { anthropic: {} }, false)), []);
  assert.deepEqual(
    refusedVariables(
      [],
      { ANTHROPIC_BASE_URL: "http://x" },
      uses(undefined, { anthropic: {} }, false),
    ),
    [],
  );
});
