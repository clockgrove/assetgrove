import { stateDir } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createS3Adapter } from "@clockgrove/grovestore";
import { sha256Hex } from "../../src/library/canonical.ts";
import { removeRuns } from "../../src/runs/remove.ts";
import { EMPTY_STORAGE } from "../../src/storage.ts";
import { useStoreAdapters } from "../../src/testing/storage.ts";
import { KEYS, R2, SECRET, fakeS3 } from "../fixtures/fake-s3.ts";

test("versioned run removal keeps locked objects and media newly referenced during confirmation", async (t) => {
  const run = "r-0000000000000001";
  const key = (hash: string) => "bucket/media/sha256/" + hash;
  const locked = sha256Hex("locked"),
    shared = sha256Hex("shared");
  const fake = fakeS3({ ID: { forbidDelete: [key(locked)] } }, { versioned: true });
  t.after(useStoreAdapters([createS3Adapter({ requestHandler: fake })]));
  fake.objects.set(key(locked), Buffer.from("locked"));
  fake.objects.set(key(shared), Buffer.from("shared"));
  function snapshot(runId: string, hashes: string[]) {
    const data = Buffer.from(
      JSON.stringify({
        records: [{ path: "run.json", text: JSON.stringify({ runId }) }],
        media: hashes.map((sha256) => ({ path: sha256, sha256 })),
      }),
    );
    const path = `bucket/media/runs/${runId}/sha256/${sha256Hex(data)}`;
    fake.objects.set(path, data);
    return { path, data };
  }
  const record = snapshot(run, [locked, shared]);
  const options = {
    stateDir,
    targetDir: process.cwd(),
    env: { S3_ID: "ID", S3_SECRET: SECRET },
    requestHandler: fake,
    settings: {
      ...EMPTY_STORAGE,
      runs: { use: "archive" },
      stores: {
        archive: {
          uri: R2,
          access: "read-write" as const,
          auth: { kind: "keys" as const, env: KEYS },
        },
      },
    },
    async confirm(_: string, body: Record<string, unknown>) {
      assert.equal(body["versioning"], "on");
      snapshot("r-0000000000000002", [shared]);
    },
  };
  const { report } = await removeRuns({ ...options, run });
  const result = await removeRuns({ ...options, apply: report });
  assert.ok("removed" in result);
  assert.deepEqual(result.removed, [sha256Hex(record.data)]);
  assert.deepEqual(result.skipped, [{ hash: shared, reason: "referenced" }]);
  assert.deepEqual(result.denied, [{ hash: locked, code: "storage_denied" }]);
  assert.deepEqual(fake.versions.get(record.path), [record.data]);
  assert.ok(fake.objects.has(key(locked)) && fake.objects.has(key(shared)));
});
