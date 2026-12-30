import "../fixtures/temporary-cwd.ts";
import { stateDir, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { SDK_PACKAGES, StoreError, createS3Adapter } from "@clockgrove/grovestore";
import type { StoreAdapter } from "@clockgrove/grovestore";
import { Client } from "@modelcontextprotocol/client";
import { configuredKeyEnv } from "../../src/guard.ts";
import { keyEnvNames, redact } from "../../src/redact.ts";
import { EMPTY_STORAGE } from "../../src/storage.ts";
import { cli } from "../../src/testing/cli.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { useStoreAdapters } from "../../src/testing/storage.ts";
import { KEYS, R2, SECRET, fakeS3 } from "../fixtures/fake-s3.ts";
import type { FakeKey } from "../fixtures/fake-s3.ts";
import { target, fileStore } from "../fixtures/storage-target.ts";

const TOKEN = "synthetic-session-token";
const AWS = "s3://bucket/media?region=us-east-1";
const MEDIA = "assets/fern-idle.png";
// The fake takes plain bodies, not the SDK's aws-chunked checksum framing.
process.env["AWS_REQUEST_CHECKSUM_CALCULATION"] = "WHEN_REQUIRED";
const ENV: Record<string, string | undefined> = { S3_ID: "ID", S3_SECRET: SECRET };

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;
type Env = Record<string, string | undefined>;

/** Whether S3_SECRET is redacted, kept from child processes and checked in tracked files. */
const registeredSecret = (): boolean =>
  keyEnvNames().includes("S3_SECRET") &&
  !redact(`printed ${SECRET}`).includes(SECRET) &&
  configuredKeyEnv({
    providers: {},
    storage: {
      ...EMPTY_STORAGE,
      stores: { m: { uri: R2, access: "read", auth: { kind: "keys", env: KEYS } } },
    },
  }).includes("S3_SECRET");

const cleanups: Array<() => void> = [];
// Unsigned picks of one fixture are the same bytes, so a pin or a cached copy from one test would
// answer for the next.
beforeEach(() => rm(join(stateDir, "storage"), { recursive: true, force: true }));

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

/** A handed-off asset and a store `m` at `uri` reading `env` from a fake serving `keys`; undone after the test. */
async function setup(
  uri: string,
  keys: Record<string, FakeKey>,
  {
    env = ENV,
    adapter = (real: StoreAdapter) => real,
    redistribution = "no" as "yes" | "no",
    library = undefined as Awaited<ReturnType<typeof target>> | undefined,
    whoamiOnly = false,
  } = {},
) {
  const t = library ?? (await target(redistribution));
  if (!library && !whoamiOnly) await t.handOff();
  const fake = fakeS3(keys);
  const restore = useStoreAdapters([adapter(createS3Adapter({ requestHandler: fake }))]);
  const set = (vars: Env) => {
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  set(env);
  cleanups.push(restore, () => set(saved));
  const names = { ...KEYS, ...(env["S3_TOKEN"] && { sessionToken: "S3_TOKEN" }) };
  writeSettings({
    storage: { store: { use: "m" }, stores: { m: { uri, auth: { kind: "keys", env: names } } } },
  });
  const run = async (verb = "push", ...extra: string[]): Promise<Doc> => {
    const out = await t.run(["storage", verb, ...extra]);
    assert.ok(!JSON.stringify(out).includes(SECRET), "a secret leaked");
    return out;
  };
  return { t, fake, run };
}

test("an R2 store round-trips a push and a fetch with keys; dry runs move nothing; whoami probes", async () => {
  const s = await setup(R2, { ID: {} });
  const dry = await s.run("push", "--dry-run");
  assert.deepEqual([dry.dryRun, dry.objects.length, s.fake.objects.size], [true, 1, 0]);
  assert.ok(s.fake.requests.every((r) => r.operation !== "PutObject"));
  const pushed = await s.run();
  const [object] = pushed.objects;
  assert.deepEqual(pushed.pushed, [object.sha256]);
  assert.deepEqual([pushed.store, pushed.present, pushed.bytes], ["m", [], object.size]);
  assert.deepEqual((await s.run()).present, [object]);
  await rm(join(s.t.root, MEDIA));
  const seen = s.fake.requests.length;
  const dryFetch = await s.run("fetch", "--dry-run");
  assert.deepEqual(
    [dryFetch.dryRun, dryFetch.bytes, existsSync(join(s.t.root, MEDIA)), s.fake.requests.length],
    [true, object.size, false, seen],
  );
  const fetched = await s.run("fetch");
  assert.deepEqual(fetched.objects, [{ path: MEDIA, ...object }]);
  assert.deepEqual([fetched.bytes, existsSync(join(s.t.root, MEDIA))], [object.size, true]);
  assert.ok(s.fake.requests.every((r) => r.host.endsWith("r2.cloudflarestorage.test")));

  const who = await s.run("whoami", "--remote", "--probe-write");
  assert.deepEqual(who.credentialSource, { kind: "keys", env: KEYS });
  assert.equal(who.store, "m");
  for (const op of ["put", "get", "has", "list"])
    assert.deepEqual(who.operations[op], { state: "allowed", learnedBy: "probe" });
  assert.deepEqual(
    [who.probe.size, who.probe.present],
    ["assetgrove storage probe\n".length, false],
  );
  const again = await s.run("whoami", "--probe-write");
  assert.equal(again.probe.present, true);
  const human = (await cli(["storage", "whoami", "--target", s.t.root])).stdout;
  assert.ok(human.includes("credentials keys (id S3_ID, secret S3_SECRET)"), human);
});

test("a write probe into a missing bucket fails; a read probe's forbidden answer may hide a missing object", async () => {
  const missing = await setup(R2, { ID: { noBucket: true } }, { whoamiOnly: true });
  const { error } = await missing.run("whoami", "--probe-write");
  assert.equal(error.code, "storage_missing");
  assert.equal(missing.fake.objects.size, 0);
  const forbidden = await setup(
    R2,
    { ID: { forbid: ["HeadObject", "GetObject"] } },
    { library: missing.t },
  );
  const who = await forbidden.run("whoami", "--remote");
  assert.deepEqual(who.operations.has, { state: "denied", learnedBy: "probe", mayBeAbsent: true });
});

test("a read-only MCP server offers no write probe; elsewhere whoami is not annotated read-only", async () => {
  const s = await setup(R2, { ID: {} }, { whoamiOnly: true });
  const tools = async (readOnly: boolean) => {
    const client = new Client({ name: "whoami-test", version: "0" });
    await connectMcp(client, { target: s.t.root, readOnly });
    const tool = (await client.listTools()).tools.find((t) => t.name === "storage_whoami")!;
    const call = readOnly
      ? await client.callTool({
          name: "storage_whoami",
          arguments: { target: s.t.root, probeWrite: true },
        })
      : undefined;
    await client.close();
    return { tool, doc: call?.structuredContent as Doc };
  };
  const readOnly = await tools(true);
  assert.ok(!Object.keys(readOnly.tool.inputSchema.properties ?? {}).includes("probeWrite"));
  assert.equal(readOnly.tool.annotations?.readOnlyHint, true);
  assert.equal(readOnly.doc["ok"], false);
  assert.equal(readOnly.doc["error"].code, "invalid_input");
  assert.deepEqual([s.fake.objects.size, s.fake.requests.length], [0, 0]);
  const full = await tools(false);
  assert.equal(full.tool.annotations?.readOnlyHint, false);
  assert.ok(Object.keys(full.tool.inputSchema.properties ?? {}).includes("probeWrite"));
  assert.ok(registeredSecret(), "the store's secret is registered for redaction");
});

test("a store id variable may not name a secret or session token", async () => {
  const t = await target("no");
  writeSettings({
    storage: {
      store: { use: "m" },
      stores: {
        m: { uri: R2, auth: { kind: "keys", env: { id: "S3_SECRET", secret: "S3_SECRET" } } },
      },
    },
  });
  const { error } = (await t.run(["storage", "whoami"])) as Doc;
  assert.equal(error.code, "settings_invalid");
  assert.ok(error.message.includes("S3_SECRET"));
});

test("a bucket store holds private media only: a public asset's media is never pushed", async () => {
  const s = await setup(R2, { ID: {} }, { redistribution: "yes" });
  assert.deepEqual((await s.run()).objects, []);
  assert.deepEqual([s.fake.objects.size, s.fake.requests.length], [0, 0]);
});

test("whoami reports the configured expiry of explicit S3 keys", async () => {
  const END = "2099-01-01T00:00:00.000Z";
  const s = await setup(AWS, { ID: {} }, { env: { ...ENV, END } });
  const auth = { kind: "key", env: { ...KEYS, expiresAt: "END" } };
  writeSettings({ storage: { store: { use: "m" }, stores: { m: { uri: AWS, auth } } } });
  assert.equal((await s.run("whoami")).expiresAt, END);
});

test("an AWS store sends the session token the settings name", async () => {
  const s = await setup(AWS, { ID: { sessionToken: TOKEN } }, { env: { ...ENV, S3_TOKEN: TOKEN } });
  assert.equal((await s.run()).error, undefined);
  assert.equal(s.fake.objects.size, 1);
  assert.ok(s.fake.requests.every((r) => r.headers["x-amz-security-token"] === TOKEN));
});

test("an unset credential variable, or an ambient AWS variable, is settings_invalid naming it before any request", async () => {
  const cases: Array<[Env, string]> = [
    [{ S3_ID: undefined, S3_SECRET: SECRET }, "S3_ID"],
    [{ ...ENV, AWS_ACCESS_KEY_ID: "x" }, "AWS_ACCESS_KEY_ID"],
  ];
  for (const [env, name] of cases) {
    const s = await setup(AWS, { ID: {} }, { env });
    const { error } = await s.run();
    assert.equal(error.code, "settings_invalid");
    assert.ok(error.message.includes(name));
    assert.equal(s.fake.requests.length, 0);
  }
});

test("evict and evict --cache refuse an ambient AWS variable before any request and keep local data", async () => {
  const s = await setup(AWS, { ID: {} });
  assert.equal((await s.run()).error, undefined);
  const seen = s.fake.requests.length;
  process.env["AWS_ACCESS_KEY_ID"] = "x";
  cleanups.push(() => delete process.env["AWS_ACCESS_KEY_ID"]);
  for (const extra of [["fern-idle"], ["--cache"]]) {
    const { error } = await s.run("evict", ...extra);
    assert.equal(error?.code, "settings_invalid");
    assert.ok(error.message.includes("AWS_ACCESS_KEY_ID"), error.message);
  }
  assert.equal(s.fake.requests.length, seen);
  assert.ok(existsSync(join(s.t.root, MEDIA)));
});

test("status and doctor --remote name the store and sizes, keep mayBeAbsent, and check the environment before any request", async () => {
  const s = await setup(AWS, { ID: {} });
  const [object] = (await s.run()).objects;
  const status = await s.run("status", "--remote");
  assert.equal(status.store, "m");
  const [file] = status.assets.flatMap((a: Doc) => a.files);
  assert.deepEqual([file.sha256, file.size, file.remote], [object.sha256, object.size, "held"]);
  const human = (await cli(["storage", "status", "--remote", "--target", s.t.root])).stdout;
  assert.ok(human.includes("store m") && human.includes(`${object.size} bytes`), human);

  const forbidden = await setup(
    AWS,
    { ID: { forbid: ["HeadObject", "GetObject"] } },
    { library: s.t },
  );
  const denied = (await forbidden.run("status", "--remote")).assets[0].files[0];
  assert.deepEqual([denied.remote, denied.mayBeAbsent], ["denied", true]);
  const findings = (await forbidden.t.run(["doctor", "--remote"])).findings as Doc[];
  const finding = findings.find((f) => f.code === "storage-denied")!;
  assert.ok(finding.problem.includes("may also be absent"), finding.problem);

  const cases: Array<[Env, string]> = [
    [{ ...ENV, S3_SECRET: undefined }, "S3_SECRET"],
    [{ ...ENV, AWS_ACCESS_KEY_ID: "x" }, "AWS_ACCESS_KEY_ID"],
  ];
  for (const [env, name] of cases) {
    const r = await setup(AWS, { ID: {} }, { env, library: s.t });
    const { error } = await r.run("status", "--remote");
    assert.equal(error.code, "settings_invalid");
    assert.ok(error.message.includes(name), error.message);
    const doctor = await r.t.run(["doctor", "--remote"]);
    const failed = (doctor.findings as Doc[]).find((f) => f.code === "storage-remote-failed")!;
    assert.ok(failed.problem.includes(name), failed.problem);
    assert.equal(r.fake.requests.length, 0);
  }

  const offline = await setup(AWS, { ID: {} }, { library: s.t });
  const both = await offline.t.run(["doctor", "--offline", "--remote"]);
  assert.ok(both.error !== undefined && both.error.code !== undefined);
  assert.equal(offline.fake.requests.length, 0);
});

test("a store with no auth, or an auth its scheme does not take, is settings_invalid naming the sources", async () => {
  const t = await target("no");
  const refused = async (m: object) => {
    writeSettings({ storage: { store: { use: "m" }, stores: { m } } } as never);
    return (await t.run(["storage", "push"])).error as Doc;
  };
  const none = await refused({ uri: AWS });
  assert.equal(none.code, "settings_invalid");
  for (const word of ["storage.stores.m", "keys", "local", "git", "none"])
    assert.ok(none.message.includes(word));
  const wrong = await refused({
    uri: "FILE:///x",
    auth: { kind: "keys", env: { id: "A", secret: "B" } },
  });
  assert.equal(wrong.code, "settings_invalid");
  assert.ok(wrong.message.includes("local"));
});

test("a store's refusals keep their codes and name the store, operation and identity", async () => {
  const cases: Array<[Record<string, FakeKey>, string, string, boolean?]> = [
    [{ ID: { forbid: ["PutObject"] } }, "storage_denied", "put"],
    [{ ID: { forbid: ["HeadObject", "GetObject"] } }, "storage_denied", "has", true],
    [{ ID: { expired: true } }, "storage_expired", "has"],
    [{}, "storage_unauthenticated", "has"],
  ];
  const library = await target("no");
  await library.handOff();
  for (const [keys, code, operation, absent] of cases) {
    const s = await setup(AWS, keys, { library });
    const { error } = await s.run();
    assert.equal(error.code, code);
    assert.deepEqual(
      [error.store, error.identity, error.operation],
      ["s3://bucket/media", "ID", operation],
    );
    if (absent) assert.equal(error.mayBeAbsent, true);
  }
  const s = await setup(AWS, { ID: {} }, { library });
  await rm(join(s.t.root, MEDIA));
  assert.equal((await s.run("fetch")).error.code, "storage_missing");
});

test("a missing SDK is storage_failed naming the packages and the install command, before any request", async () => {
  const packages = [...SDK_PACKAGES.s3.base];
  const missing = (): StoreAdapter => ({
    scheme: "s3",
    open() {
      const details = { packages, install: "npm install x" };
      throw new StoreError("unsupported", "no SDK", { details });
    },
  });
  const s = await setup(AWS, { ID: {} }, { adapter: missing });
  const { error } = await s.run();
  assert.equal(error.code, "storage_failed");
  assert.deepEqual([error.packages, error.install], [packages, "npm install x"]);
  assert.equal(s.fake.requests.length + s.fake.objects.size, 0);
});

const asset = "fern-idle";
const after = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

test("share requires an explicit expiry within the S3 limit before any request", async (t) => {
  const s = await setup(AWS, { ID: {} });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  assert.equal((await s.run("share", asset)).error.code, "invalid_input");
  for (const seconds of [604799, 604800, 604801]) {
    const { error } = await s.run("share", asset, "--until", after(seconds));
    assert.equal(error.code, seconds > 604800 ? "invalid_input" : "confirmation_required");
  }
  assert.equal(s.fake.requests.length, 0);
});

test("local media cannot be shared", async () => {
  const s = await setup(AWS, { ID: {} });
  await s.run("set", asset, "--level", "local");
  assert.equal((await s.run("share", asset, "--until", after(60))).error.code, "invalid_input");
  assert.equal(s.fake.requests.length, 0);
});

test("file, git and https stores report share as unsupported", async () => {
  const t = await target("no");
  await t.handOff();
  const file = fileStore(t.root);
  for (const storage of [
    file.storage,
    { store: file.dir },
    {
      store: { use: "web" },
      stores: { web: { uri: "https://example.test/media", auth: { kind: "none" as const } } },
    },
  ]) {
    writeSettings({ storage });
    const who = (await t.run(["storage", "whoami"])) as Doc;
    assert.equal(who.operations?.share.state, "unsupported", JSON.stringify(who.error));
    const { error } = (await t.run(["storage", "share", asset, "--until", after(90)])) as Doc;
    assert.equal(error.operation, "share");
  }
});

test("SAS refuses missing permissions and sharing before opening a store", async (t) => {
  const fixture = await target("no");
  await fixture.handOff();
  let opened = 0;
  const open = (): never => {
    opened++;
    throw new Error("unexpected open");
  };
  t.after(useStoreAdapters([{ scheme: "az", open }]));
  const auth = { kind: "sas", env: { token: "ART_SAS" } };
  const art = { uri: "az://account/container", auth };
  writeSettings({ storage: { store: { use: "art" }, stores: { art } } });
  t.after(() => {
    delete process.env["ART_SAS"];
  });
  for (const [sp, operation, ...args] of [
    ["r", "list", "prune"],
    ["l", "get", "prune"],
    ["rl", "remove", "prune", "--apply", "a".repeat(64)],
    ["rld", "share", "share", asset, "--until", after(90)],
  ]) {
    process.env["ART_SAS"] = `sp=${sp}&sig=synthetic`;
    const { error } = (await fixture.run(["storage", ...args])) as Doc;
    assert.deepEqual(
      [error.code, error.store, error.operation, opened],
      ["storage_denied", "art", operation, 0],
    );
  }
});
