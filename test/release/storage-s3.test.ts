import { writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  S3_SDK_PACKAGES,
  S3_SDK_VERSION,
  StoreError,
  createS3Adapter,
} from "@clockgrove/grovestore";
import type { StoreAdapter } from "@clockgrove/grovestore";
import { cli } from "../../src/testing/cli.ts";
import { useStoreAdapters } from "../../src/testing/storage.ts";
import { FakeS3 } from "../fixtures/fake-s3.ts";
import type { FakeKey } from "../fixtures/fake-s3.ts";
import { target } from "../fixtures/storage-target.ts";

const SECRET = "synthetic-secret-value";
const TOKEN = "synthetic-session-token";
const R2 = "s3://bucket/media?endpoint=https://acct.r2.cloudflarestorage.test&region=auto";
const AWS = "s3://bucket/media?region=us-east-1";
const MEDIA = "assets/fern-idle.png";

interface Out {
  error?: Record<string, unknown> & { code: string; message: string };
  [field: string]: unknown;
}

/** A handed-off private asset, an S3 store `m` reading `env`, a fake serving `keys`, and `done`. */
async function setup(
  uri: string,
  keys: Record<string, FakeKey>,
  env: Record<string, string | undefined> = { S3_ID: "ID", S3_SECRET: SECRET },
  adapter: (real: StoreAdapter) => StoreAdapter = (real) => real,
) {
  const t = await target("no");
  await t.handOff();
  const fake = new FakeS3(keys);
  const restore = useStoreAdapters([adapter(createS3Adapter({ requestHandler: fake }))]);
  const before = { ...process.env };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const names = {
    id: "S3_ID",
    secret: "S3_SECRET",
    ...(env["S3_TOKEN"] && { sessionToken: "S3_TOKEN" }),
  };
  writeSettings({
    storage: { store: { use: "m" }, stores: { m: { uri, auth: { kind: "keys", env: names } } } },
  });
  const run = async (verb = "push", ...extra: string[]): Promise<Out> => {
    const r = await cli(["storage", verb, "--target", t.root, "--json", ...extra]);
    for (const text of [r.stdout, r.stderr]) assert.ok(!text.includes(SECRET), "a secret leaked");
    return JSON.parse(r.stdout) as Out;
  };
  const done = () => {
    restore();
    for (const k of Object.keys(env)) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
  };
  return { t, fake, run, done };
}

/** Runs `body` with a setup, then undoes it. */
async function using(
  args: Parameters<typeof setup>,
  body: (s: Awaited<ReturnType<typeof setup>>) => Promise<void>,
) {
  const s = await setup(...args);
  try {
    await body(s);
  } finally {
    s.done();
  }
}

test("an R2 store round-trips a push and a fetch with keys, touching only the R2 host", () =>
  using([R2, { ID: {} }], async (s) => {
    const pushed = await s.run();
    assert.equal(pushed.error, undefined);
    assert.equal(s.fake.objects.size, 1);
    const [object] = pushed["objects"] as Array<{ sha256: string; size: number }>;
    assert.equal(pushed["store"], "m");
    assert.deepEqual(pushed["pushed"], [object!.sha256]);
    assert.deepEqual([pushed["present"], pushed["bytes"]], [[], object!.size]);
    assert.deepEqual((await s.run())["present"], [object]);
    await rm(join(s.t.root, MEDIA));
    const fetched = await s.run("fetch");
    assert.deepEqual(fetched["objects"], [{ path: MEDIA, ...object }]);
    assert.deepEqual([fetched["store"], fetched["bytes"]], ["m", object!.size]);
    assert.ok(existsSync(join(s.t.root, MEDIA)));
    assert.ok(s.fake.requests.every((r) => r.host.endsWith("r2.cloudflarestorage.test")));
  }));

test("a bucket store holds private media only: a public asset's media is never pushed", async () => {
  const t = await target("yes");
  await t.handOff();
  const fake = new FakeS3({ ID: {} });
  const restore = useStoreAdapters([createS3Adapter({ requestHandler: fake })]);
  process.env["S3_ID"] = "ID";
  process.env["S3_SECRET"] = SECRET;
  try {
    const env = { id: "S3_ID", secret: "S3_SECRET" };
    const stores = { m: { uri: R2, auth: { kind: "keys", env } } };
    writeSettings({ storage: { store: { use: "m" }, stores } } as never);
    const r = await cli(["storage", "push", "--target", t.root, "--json"]);
    assert.deepEqual(
      [JSON.parse(r.stdout).objects, fake.objects.size, fake.requests.length],
      [[], 0, 0],
    );
  } finally {
    restore();
    delete process.env["S3_ID"];
    delete process.env["S3_SECRET"];
  }
});

test("dry runs move nothing, and whoami probes read and write with the named variables", () =>
  using([R2, { ID: {} }], async (s) => {
    const dry = await s.run("push", "--dry-run");
    assert.deepEqual(
      [dry["dryRun"], dry["present"], (dry["objects"] as unknown[]).length],
      [true, [], 1],
    );
    assert.equal(
      s.fake.requests.some((r) => r.operation === "PutObject"),
      false,
    );
    assert.equal(s.fake.objects.size, 0);
    await rm(join(s.t.root, MEDIA));
    s.fake.requests.length = 0;
    const fetch = await s.run("fetch", "--dry-run");
    assert.deepEqual(
      [fetch["dryRun"], fetch["bytes"], existsSync(join(s.t.root, MEDIA))],
      [true, null, false],
    );
    assert.deepEqual(
      (fetch["objects"] as Array<{ path: string }>).map((o) => o.path),
      [MEDIA],
    );
    assert.equal(s.fake.requests.length, 0);

    const who = await s.run("whoami", "--remote", "--probe-write");
    const ops = who["operations"] as Record<string, { state: string; learnedBy: string }>;
    assert.deepEqual(who["credentialSource"], {
      kind: "keys",
      env: { id: "S3_ID", secret: "S3_SECRET" },
    });
    assert.equal(who["store"], "m");
    for (const op of ["put", "get", "has", "list"])
      assert.deepEqual(ops[op], { state: "allowed", learnedBy: "probe" });
    assert.equal((who["probe"] as { size: number }).size, "assetgrove storage probe\n".length);
    assert.equal(s.fake.objects.size, 1);
  }));

test("an AWS store sends the session token the settings name", () =>
  using(
    [AWS, { ID: { sessionToken: TOKEN } }, { S3_ID: "ID", S3_SECRET: SECRET, S3_TOKEN: TOKEN }],
    async (s) => {
      assert.equal((await s.run()).error, undefined);
      assert.equal(s.fake.objects.size, 1);
      assert.ok(s.fake.requests.every((r) => r.headers["x-amz-security-token"] === TOKEN));
    },
  ));

test("an unset credential variable is settings_invalid naming the variable, before any request", () =>
  using([AWS, { ID: {} }, { S3_ID: undefined, S3_SECRET: SECRET }], async (s) => {
    const { error } = await s.run();
    assert.equal(error?.code, "settings_invalid");
    assert.ok(error.message.includes("S3_ID"));
    assert.equal(s.fake.requests.length, 0);
  }));

test("AWS variables are refused when a storage store is s3, as for an s3 search store", () =>
  using(
    [AWS, { ID: {} }, { S3_ID: "ID", S3_SECRET: SECRET, AWS_ACCESS_KEY_ID: "x" }],
    async (s) => {
      const { error } = await s.run();
      assert.equal(error?.code, "settings_invalid");
      assert.ok(error.message.includes("AWS_ACCESS_KEY_ID"));
      assert.equal(s.fake.requests.length, 0);
    },
  ));

test("a store with no auth, or an auth its scheme does not take, is settings_invalid naming the sources", async () => {
  const t = await target("no");
  const refused = async (m: object) => {
    writeSettings({ storage: { store: { use: "m" }, stores: { m } } } as never);
    const r = await cli(["storage", "push", "--target", t.root, "--json"]);
    return (JSON.parse(r.stdout) as Out).error!;
  };
  const none = await refused({ uri: AWS });
  assert.equal(none.code, "settings_invalid");
  for (const word of ["storage.stores.m", "keys", "local", "git", "none"])
    assert.ok(none.message.includes(word));
  const keys = { kind: "keys", env: { id: "A", secret: "B" } };
  const wrong = await refused({ uri: "FILE:///x", auth: keys });
  assert.equal(wrong.code, "settings_invalid");
  assert.ok(wrong.message.includes("local"));
});

test("a store's refusals keep their codes and name the store, operation and identity", async () => {
  const cases: Array<[Record<string, FakeKey>, string, string]> = [
    [{ ID: { forbid: ["PutObject"] } }, "storage_denied", "put"],
    [{ ID: { expired: true } }, "storage_expired", "has"],
    [{}, "storage_unauthenticated", "has"],
  ];
  for (const [keys, code, operation] of cases) {
    await using([AWS, keys], async (s) => {
      const { error } = await s.run();
      assert.equal(error?.code, code);
      assert.deepEqual(
        [error["store"], error["identity"], error["operation"]],
        ["s3://bucket/media", "ID", operation],
      );
    });
  }
  await using([AWS, { ID: {} }], async (s) => {
    await rm(join(s.t.root, MEDIA));
    assert.equal((await s.run("fetch")).error?.code, "storage_missing");
  });
});

test("a refused HEAD says the object may be absent", () =>
  using([AWS, { ID: { forbid: ["HeadObject"] } }], async (s) => {
    const { error } = await s.run();
    assert.equal(error?.code, "storage_denied");
    assert.equal(error["mayBeAbsent"], true);
    assert.equal(s.fake.objects.size, 0);
  }));

test("a missing SDK is storage_failed naming the packages and the install command, before any request", () => {
  const missing = (): StoreAdapter => ({
    scheme: "s3",
    open() {
      const packages = S3_SDK_PACKAGES.map((name) => ({ name, version: S3_SDK_VERSION }));
      throw new StoreError("unsupported", "needs the AWS SDK", {
        details: { packages, install: "npm install x" },
      });
    },
  });
  return using([AWS, { ID: {} }, undefined, missing], async (s) => {
    const { error } = await s.run();
    assert.equal(error?.code, "storage_failed");
    assert.deepEqual(error["packages"], [
      { name: "@aws-sdk/client-s3", version: "3.1194.0" },
      { name: "@aws-sdk/lib-storage", version: "3.1194.0" },
    ]);
    assert.equal(error["install"], "npm install x");
    assert.equal(s.fake.requests.length + s.fake.objects.size, 0);
  });
});
