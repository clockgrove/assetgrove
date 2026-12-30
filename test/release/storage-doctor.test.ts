import { stateDir, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { SDK_PACKAGES, createS3Adapter, StoreRegistry, StoreError } from "@clockgrove/grovestore";
import { checkPrerequisites } from "../../src/prerequisites.ts";
import type { PrerequisiteInput } from "../../src/prerequisites.ts";
import {
  pushToStore,
  resolveStore,
  StorageError,
  EMPTY_STORAGE,
  storageSettingsSchema,
  storeCredentialSource,
} from "../../src/storage.ts";
import type { StoreAuth } from "../../src/storage.ts";
import { cli } from "../../src/testing/cli.ts";
import { useStoreAdapters } from "../../src/testing/storage.ts";
import { sha, target } from "../fixtures/storage-target.ts";
import { KEYS, R2, SECRET, fakeS3 } from "../fixtures/fake-s3.ts";

const ENV = { S3_ID: "FAKEID", S3_SECRET: SECRET };

/** Settings with the one store `name`, chosen, at `uri` with `auth`. */
const withStore = (name: string, uri: string, auth: StoreAuth) => ({
  stateDir,
  storage: {
    ...EMPTY_STORAGE,
    store: { use: name },
    stores: { [name]: { uri, access: "read-write" as const, auth } },
  },
});

/** Doctor's prerequisites for an R2 store `m` served by a fake that knows key FAKEID. */
async function doctor(
  extra: Partial<PrerequisiteInput> = {},
  env: Record<string, string> = ENV,
  keys: Parameters<typeof fakeS3>[0] = { FAKEID: {} },
) {
  const fake = fakeS3(keys);
  const restore = useStoreAdapters([createS3Adapter({ requestHandler: fake })]);
  try {
    const list = await checkPrerequisites({
      targetDir: stateDir,
      settings: withStore("m", R2, { kind: "keys", env: KEYS }),
      env,
      ...extra,
    });
    assert.ok(!JSON.stringify(list).includes(SECRET), "a secret leaked");
    return { fake, byId: (id: string) => list.find((p) => p.id === id) };
  } finally {
    restore();
  }
}

test("a reachable R2 store is ok with identity and access; --offline checks the SDK and variables without reaching it", async () => {
  const { byId } = await doctor({ sdkInstalled: () => true });
  for (const id of ["storage-store:m", "storage-identity", "storage-access"])
    assert.equal(byId(id)?.status, "ok", id);
  assert.ok(byId("storage-identity")!.detail.includes("FAKEID"));
  assert.ok(byId("storage-access")!.detail.includes("read-write; put "));
  const { fake, byId: offlineById } = await doctor({ offline: true });
  assert.deepEqual([fake.requests.length, offlineById("storage-identity")], [0, undefined]);
  assert.equal(offlineById("storage-store:m")?.status, "ok");
});

test("a missing SDK is missing with the install command and version, a missing variable is named, and neither asks the store", async () => {
  const noSdk = await doctor({ offline: true, sdkInstalled: () => false });
  const store = noSdk.byId("storage-store:m")!;
  assert.equal(noSdk.fake.requests.length, 0);
  assert.deepEqual([store.status, store.blocks], ["missing", "storage"]);
  assert.equal(
    store.fix,
    `npm install ${SDK_PACKAGES.s3.base.map((p) => `${p.name}@${p.version}`).join(" ")}`,
  );
  for (const pkg of SDK_PACKAGES.s3.base) assert.ok(store.detail.includes(pkg.name));
  const unset = await doctor({ sdkInstalled: () => true }, { S3_ID: "FAKEID" });
  assert.equal(unset.byId("storage-store:m")?.status, "missing");
  assert.ok(unset.byId("storage-store:m")!.detail.includes("S3_SECRET"));
  assert.equal(unset.fake.requests.length, 0);
});

test("an ambient AWS variable is refused before doctor asks the store; --offline still checks the rest", async () => {
  const env = { ...ENV, AWS_ACCESS_KEY_ID: "ambient" };
  const online = await doctor({ sdkInstalled: () => true }, env);
  const store = online.byId("storage-store:m")!;
  assert.deepEqual([store.status, online.fake.requests.length], ["missing", 0]);
  assert.ok(store.detail.includes("AWS_ACCESS_KEY_ID"));
  assert.equal(online.byId("storage-identity"), undefined);
  const offline = await doctor({ sdkInstalled: () => true, offline: true }, env);
  assert.equal(offline.byId("storage-store:m")?.status, "ok");
});

test("a forbidden answer that may hide a missing object says the object may also be absent", async () => {
  const forbidden = await doctor({ sdkInstalled: () => true }, ENV, {
    FAKEID: { forbid: ["HeadObject", "GetObject"] },
  });
  const store = forbidden.byId("storage-store:m")!;
  assert.equal(store.status, "missing");
  assert.ok(store.detail.includes("storage_denied"), store.detail);
  assert.ok(store.detail.includes("the object may also be absent"), store.detail);
});

test("a git store is asked without a clone, and its address is shown without a password", async () => {
  const uri = "git:https://user:example-pass@unreachable.invalid/a.git";
  const input = (offline: boolean): PrerequisiteInput => ({
    targetDir: stateDir,
    settings: withStore("g", uri, { kind: "git" }),
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    offline,
    hostTimeoutMs: 5_000,
  });
  for (const offline of [true, false]) {
    const list = await checkPrerequisites(input(offline));
    assert.ok(!JSON.stringify(list).includes("example-pass"), "a password leaked");
    const store = list.find((p) => p.id === "storage-store:g")!;
    assert.equal(store.status, offline ? "ok" : "missing");
    if (!offline) assert.ok(store.detail.includes("git ls-remote failed"), store.detail);
  }
});

const azure = withStore("art", "az://account/container", { kind: "sas", env: { token: "SAS" } });

function cloudStandIns() {
  const sources: Record<string, string> = {
    "@azure/storage-blob": `export class AnonymousCredential {}
      export const isRestError = () => true;
      export const newPipeline = () => ({factories: []});
      export class BlobServiceClient {}
      export class ContainerClient {
        constructor(url){this.statusCode = Number(new URL(url).searchParams.get("status"))}
        getBlockBlobClient(){return {exists:()=>{if (this.statusCode) throw {statusCode:this.statusCode}; return false}}}
      }`,
    "@google-cloud/storage":
      "export class Storage {storageTransport={authClient:{sign(){},request(){}}}; bucket(){return {file:()=>({exists:async()=>[false]})}}}",
  };
  const hooks = registerHooks({
    resolve(name, ctx, next) {
      const src = sources[name];
      return src
        ? { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(src) }
        : next(name, ctx);
    },
  });
  return () => hooks.deregister();
}

test("cloud settings match every credential kind requested by each GroveStore adapter", async (t) => {
  t.after(cloudStandIns());
  const service = { clientEmail: "E", projectId: "G", privateKey: "K" };
  const auths = [
    { kind: "key", env: { id: "I", secret: "S" } },
    { kind: "profile", env: { profile: "P" } },
    { kind: "accountKey", env: { accountKey: "A" } },
    { kind: "sas", env: { token: "T" } },
    { kind: "serviceAccount", env: service },
    { kind: "identity" },
  ] as const;
  const registry = new StoreRegistry();
  for (const uri of ["s3://bucket?region=us-east-1", "az://account/container", "gs://bucket"]) {
    const accepts = [];
    const scheme = new URL(uri).protocol.slice(0, -1);
    const request = { scheme, uri, accepts: [], operations: [] };
    for (const auth of auths) {
      if (!storageSettingsSchema.safeParse({ stores: { m: { uri, auth } } }).success) continue;
      const values =
        "env" in auth ? Object.fromEntries(Object.values(auth.env).map((k) => [k, k])) : {};
      accepts.push((await storeCredentialSource("m", auth, values).resolve(request))?.kind);
    }
    const error = await registry.open(uri).catch((e: StoreError) => e);
    assert.ok(error instanceof StoreError && error.kind === "unauthenticated");
    assert.deepEqual(error.details["accepts"], accepts);
  }
});

test("Azure SDK stand-in distinguishes denied, missing, expired and absent credentials", async (t) => {
  t.after(cloudStandIns());
  const fixture = await target("no");
  await fixture.handOff();
  writeSettings({ storage: azure.storage });
  const args = ["storage", "push", "--target", fixture.root, "--json"];
  const abs = join(fixture.root, "assets", "fern-idle.png");
  const files = [{ abs, sha256: sha(await readFile(abs)) }];
  for (const [query, code] of [
    ["status=403", "storage_denied"],
    ["status=404", "storage_missing"],
    ["status=401", "storage_unauthenticated"],
    ["se=2000-01-01T00:00:00Z", "storage_expired"],
  ]) {
    const env = { ...process.env, SAS: `sig=${SECRET}&${query}` };
    if (code === "storage_missing" || code === "storage_unauthenticated") {
      await assert.rejects(
        pushToStore(() => resolveStore(azure.storage, stateDir, fixture.root, { env }), files),
        (error: unknown) => {
          assert.ok(error instanceof StorageError);
          assert.equal(error.code, code);
          assert.ok(!error.message.includes(SECRET));
          return true;
        },
      );
      continue;
    }
    const { stdout } = await cli(args, { env });
    assert.ok(!stdout.includes(SECRET));
    const { error } = JSON.parse(stdout);
    assert.equal(error.code, code);
    if (code === "storage_expired") assert.ok(error.message.includes("SAS"));
  }
});

test("whoami and doctor report Azure and Google credentials and expiry without secrets", async (t) => {
  t.after(cloudStandIns());
  const expiresAt = "2099-01-01T00:00:00.000Z";
  const SAS = `sig=${SECRET}&se=${expiresAt}`;
  const env = { ...process.env, SAS, ID: "art", KEY: SECRET, END: expiresAt };
  const fields = { clientEmail: "ID", projectId: "ID", privateKey: "KEY", expiresAt: "END" };
  const google = withStore("art", "gs://bucket/media", { kind: "serviceAccount", env: fields });
  const options = { targetDir: stateDir, env, sdkInstalled: () => true };
  for (const settings of [azure, google]) {
    writeSettings({ storage: settings.storage });
    const { stdout, code } = await cli(["storage", "whoami", "--json"], { env });
    assert.equal(code, 0);
    const who = JSON.parse(stdout);
    assert.equal(who.auth, settings.storage.stores["art"]!.auth.kind);
    assert.equal(who.expiresAt, expiresAt);
    for (const op of ["list", "remove"]) assert.equal(who.operations[op].state, "unknown");
    const list = await checkPrerequisites({ ...options, settings });
    assert.ok(!(stdout + JSON.stringify(list)).includes(SECRET));
    for (const id of ["storage-identity", "storage-access"]) {
      const result = list.find((p) => p.id === id);
      assert.equal(result?.status, "ok");
      assert.ok(result?.detail.includes(expiresAt));
    }
  }
});

test("doctor identifies missing credential SDKs using GroveStore's install command", async () => {
  const options = { targetDir: stateDir, offline: true, env: { ART_PROFILE: "art" } };
  for (const [uri, auth, pkg] of [
    [R2, { kind: "profile", env: { profile: "ART_PROFILE" } }, SDK_PACKAGES.s3.profile],
    [R2, { kind: "identity" }, SDK_PACKAGES.s3.identity],
    ["az://account/container", { kind: "identity" }, SDK_PACKAGES.az.identity],
    ["gs://bucket/media", { kind: "identity" }, SDK_PACKAGES.gs.identity],
  ] as const) {
    const settings = withStore("art", uri, auth);
    const sdkInstalled = (name: string) => name !== pkg.name;
    const list = await checkPrerequisites({ ...options, settings, sdkInstalled });
    const store = list.find((p) => p.id === "storage-store:art");
    assert.equal(store?.fix, `npm install ${pkg.name}@${pkg.version}`);
  }
});
