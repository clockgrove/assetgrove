import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { S3_SDK_PACKAGES, S3_SDK_VERSION, createS3Adapter } from "@clockgrove/grovestore";
import { checkPrerequisites } from "../../src/prerequisites.ts";
import type { PrerequisiteInput } from "../../src/prerequisites.ts";
import { useStoreAdapters } from "../../src/testing/storage.ts";
import { FakeS3 } from "../fixtures/fake-s3.ts";

const SECRET = "synthetic-secret-value";
const R2 = "s3://bucket/media?endpoint=https://acct.r2.cloudflarestorage.test&region=auto";
const ENV = { S3_ID: "FAKEID", S3_SECRET: SECRET };

/** Doctor's prerequisites for an R2 store `m` served by a fake that knows key FAKEID. */
async function doctor(extra: Partial<PrerequisiteInput> = {}, env: Record<string, string> = ENV) {
  const fake = new FakeS3({ FAKEID: {} });
  const restore = useStoreAdapters([createS3Adapter({ requestHandler: fake })]);
  try {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-doctor-s3-")));
    const list = await checkPrerequisites({
      targetDir: join(root, "target"),
      settings: {
        stateDir: join(root, "state"),
        storage: {
          repositories: {},
          store: { use: "m" },
          stores: {
            m: {
              uri: R2,
              access: "read-write",
              auth: { kind: "keys", env: { id: "S3_ID", secret: "S3_SECRET" } },
            },
          },
        },
      },
      env,
      ...extra,
    });
    assert.ok(!JSON.stringify(list).includes(SECRET), "a secret leaked");
    const byId = (id: string) => list.find((p) => p.id === id);
    return { fake, byId };
  } finally {
    restore();
  }
}

test("a reachable R2 store with its SDK and variables is ok, with identity and access", async () => {
  const { byId } = await doctor({ sdkInstalled: () => true });
  for (const id of ["storage-store:m", "storage-identity", "storage-access"])
    assert.equal(byId(id)?.status, "ok", id);
  assert.ok(byId("storage-identity")!.detail.includes("FAKEID"));
  assert.ok(byId("storage-access")!.detail.includes("read-write; put "));
});

test("a missing SDK is missing with the install command and version", async () => {
  const { byId } = await doctor({ sdkInstalled: () => false });
  const store = byId("storage-store:m")!;
  assert.equal(store.status, "missing");
  assert.equal(store.blocks, "storage");
  assert.equal(
    store.fix,
    `npm install --save-exact ${S3_SDK_PACKAGES.map((p) => `${p}@${S3_SDK_VERSION}`).join(" ")}`,
  );
  for (const pkg of S3_SDK_PACKAGES) assert.ok(store.detail.includes(pkg));
});

test("an unset variable is named and the store is not asked", async () => {
  const { fake, byId } = await doctor({ sdkInstalled: () => true }, { S3_ID: "FAKEID" });
  const store = byId("storage-store:m")!;
  assert.equal(store.status, "missing");
  assert.ok(store.detail.includes("S3_SECRET"));
  assert.equal(fake.requests.length, 0);
});

test("--offline never reaches the store but still checks the SDK and variables", async () => {
  const ok = await doctor({ offline: true, sdkInstalled: () => true });
  assert.equal(ok.fake.requests.length, 0);
  assert.equal(ok.byId("storage-store:m")?.status, "ok");
  assert.equal(ok.byId("storage-identity"), undefined);
  const bad = await doctor({ offline: true, sdkInstalled: () => false }, { S3_ID: "FAKEID" });
  assert.equal(bad.fake.requests.length, 0);
  assert.equal(bad.byId("storage-store:m")?.status, "missing");
});

test("the real SDK check finds the packages GroveStore loads", async () => {
  assert.equal((await doctor({ offline: true })).byId("storage-store:m")?.status, "ok");
});
