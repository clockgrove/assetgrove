import "./fixtures/env.ts";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { shelterSpec, syntheticWorld, writeStyleBible } from "./fixtures/synthetic.ts";
import { Client } from "@modelcontextprotocol/client";
import {
  bindingOf,
  checkEnvironment,
  currentBinding,
  envUses,
  REFUSED_VARIABLES,
  refusedVariables,
  SettingsError,
} from "../src/env.ts";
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
          { providers: {}, stateDir: tmpdir(), environment: { allow: [] }, search: undefined },
          { env },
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
  for (const name of REFUSED_VARIABLES) {
    delete env[name];
    delete env[name.toLowerCase()];
  }
  return env;
}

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

test("the server starts with HTTPS_PROXY set and not allowed; a paid CLI command exits 2 settings_invalid naming the one step", async () => {
  const env: NodeJS.ProcessEnv = {
    ...cleanEnv(),
    HTTPS_PROXY: "http://proxy.invalid:3128",
    ASSETGROVE_CONFIG: await settings([]),
  };
  const server = await cli(["mcp"], { env, process: true });
  assert.equal(server.code, 0, server.stderr);
  assert.equal(server.stdout, "");

  const paid = await cli(await stageArgs(), { env });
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
    HTTPS_PROXY: "http://127.0.0.1:9",
    HTTP_PROXY: "http://127.0.0.1:9",
    NODE_EXTRA_CA_CERTS: ca.path,
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_STATE_HOME: join(home, "state"),
    APPDATA: join(home, "config"),
    LOCALAPPDATA: join(home, "state"),
  };
  delete env["ASSETGROVE_CONFIG"];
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
    for (const words of [
      "HTTPS_PROXY=http://127.0.0.1 (any port",
      `NODE_EXTRA_CA_CERTS=${ca.path} sha256:${ca.sha256}`,
    ])
      assert.ok(shown.includes(JSON.stringify(words).slice(1, -1)), words);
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
    HTTPS_PROXY: "http://proxy.invalid:3128",
    ASSETGROVE_CONFIG: await settings([
      { name: "HTTPS_PROXY", value: "http://proxy.invalid:3128" },
    ]),
  };
  const server = await cli(["mcp"], { env, process: true });
  assert.equal(server.code, 0, server.stderr);

  const paid = await cli(await stageArgs(), { env });
  assert.equal(paid.code, 0, paid.stderr);
  assert.equal((JSON.parse(paid.stdout) as { ok: boolean }).ok, true);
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

const uses = (uri: string | undefined, providers: Record<string, { adapter?: string }>) =>
  envUses({
    providers,
    ...(uri && { search: { store: { uri } } }),
  } as unknown as Parameters<typeof envUses>[0]);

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

test("TLS and proxy variables are refused whatever is configured", () => {
  const env = { HTTPS_PROXY: "http://p", NODE_EXTRA_CA_CERTS: "/ca.pem" };
  assert.deepEqual(refusedVariables([], env, uses(undefined, {})), [
    "NODE_EXTRA_CA_CERTS",
    "HTTPS_PROXY",
  ]);
});
