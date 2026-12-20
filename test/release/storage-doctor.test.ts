import { stateDir } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { S3_SDK_PACKAGES, S3_SDK_VERSION, createS3Adapter } from "@clockgrove/grovestore";
import { checkPrerequisites } from "../../src/prerequisites.ts";
import type { PrerequisiteInput } from "../../src/prerequisites.ts";
import { useStoreAdapters } from "../../src/testing/storage.ts";
import { fakeS3 } from "../fixtures/fake-s3.ts";

// Built at run time: a tracked file holding the value would trip the tracked-key guard.
const SECRET = ["synthetic", "secret", "value"].join("-");
const R2 = "s3://bucket/media?endpoint=https://acct.r2.cloudflarestorage.test&region=auto";
const ENV = { S3_ID: "FAKEID", S3_SECRET: SECRET };

/** Doctor's prerequisites for an R2 store `m` served by a fake that knows key FAKEID. */
async function doctor(
  extra: Partial<PrerequisiteInput> = {},
  env: Record<string, string> = ENV,
  keys: Parameters<typeof fakeS3>[0] = { FAKEID: {} },
) {
  const fake = fakeS3(keys);
  const restore = useStoreAdapters([createS3Adapter({ requestHandler: fake })]);
  try {
    const auth = { kind: "keys" as const, env: { id: "S3_ID", secret: "S3_SECRET" } };
    const list = await checkPrerequisites({
      targetDir: stateDir,
      settings: {
        stateDir,
        storage: {
          repositories: {},
          fetch: "explicit",
          cache: {},
          store: { use: "m" },
          stores: { m: { uri: R2, access: "read-write", auth } },
        },
      },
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
    `npm install --save-exact ${S3_SDK_PACKAGES.map((p) => `${p}@${S3_SDK_VERSION}`).join(" ")}`,
  );
  for (const pkg of S3_SDK_PACKAGES) assert.ok(store.detail.includes(pkg));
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
    FAKEID: { forbid: ["HeadObject"] },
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
    settings: {
      stateDir,
      storage: {
        repositories: {},
        fetch: "explicit",
        cache: {},
        store: { use: "g" },
        stores: { g: { uri, access: "read-write", auth: { kind: "git" } } },
      },
    },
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
