import { stateDir, writeSettings } from "../fixtures/env.ts";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { cli } from "../../src/testing/cli.ts";
import { confirmCommand } from "../../src/commands/confirm.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { loadSettings } from "../../src/settings.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createS3Adapter } from "@clockgrove/grovestore";
import { sha256Hex } from "../../src/library/canonical.ts";
import { inventory } from "../../src/runs/inventory.ts";
import { removeRuns } from "../../src/runs/remove.ts";
import { pushRun } from "../../src/runs/archive.ts";
import { EMPTY_STORAGE, resolveRunStores } from "../../src/storage.ts";
import { useStoreAdapters } from "../../src/testing/storage.ts";
import { KEYS, R2, SECRET, fakeS3 } from "../fixtures/fake-s3.ts";

function archive(t: TestContext) {
  const run = "r-0000000000000001";
  const key = (hash: string) => "bucket/media/sha256/" + hash;
  const locked = sha256Hex("locked"),
    shared = sha256Hex("shared");
  const forbidDelete = [key(locked)];
  const fake = fakeS3({ ID: { forbidDelete } }, { versioned: true });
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
  return { options, fake, record, locked, shared, run, key, forbidDelete };
}

test("archive discovery uses the named AWS profile for sibling prefixes and run objects", async (t) => {
  const { options, run } = archive(t);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "profile-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "credentials");
  writeFileSync(
    path,
    `[archive]
aws_access_key_id=ID
aws_secret_access_key=${SECRET}
`,
  );
  process.env["AWS_SHARED_CREDENTIALS_FILE"] = path;
  t.after(() => delete process.env["AWS_SHARED_CREDENTIALS_FILE"]);
  const auth = { kind: "profile" as const, env: { profile: "ARCHIVE_PROFILE" } };
  const archiveStore = { ...options.settings.stores.archive, auth };
  const { runs } = await inventory({
    ...options,
    env: { ARCHIVE_PROFILE: "archive" },
    settings: { ...options.settings, stores: { archive: archiveStore } },
  });
  assert.deepEqual(
    runs.map((r) => r.summary.runId),
    [run],
  );
});

test("versioned run removal keeps locked objects and media newly referenced during confirmation", async (t) => {
  const { options, fake, record, locked, shared, run, key } = archive(t);
  const { report } = await removeRuns({ ...options, run });
  const result = await removeRuns({ ...options, apply: report });
  assert.ok("removed" in result);
  assert.deepEqual(result.removed, [sha256Hex(record.data)]);
  assert.deepEqual(result.skipped, [{ hash: shared, reason: "referenced" }]);
  assert.deepEqual(result.denied, [{ hash: locked, code: "storage_denied" }]);
  assert.deepEqual(fake.versions.get(record.path), [record.data]);
  assert.ok(fake.objects.has(key(locked)) && fake.objects.has(key(shared)));
});

test("a confirmed removal retries unlocked media after its record is gone", async (t) => {
  const { options, fake, key, run, locked, shared, forbidDelete } = archive(t);
  const { report } = await removeRuns({ ...options, run });
  await removeRuns({ ...options, apply: report });
  forbidDelete.length = 0;
  const result = await removeRuns({ ...options, apply: report });
  assert.ok("removed" in result);
  assert.deepEqual(result.removed, [locked]);
  assert.ok(!fake.objects.has(key(locked)) && fake.objects.has(key(shared)));
});

test("a publisher cannot reuse media between the reference scan and delete", async (t) => {
  const { options, fake, run, locked, forbidDelete } = archive(t);
  forbidDelete.length = 0;
  const second = "r-0000000000000003";
  const root = realpathSync(mkdtempSync(join(tmpdir(), "concurrent-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, second);
  mkdirSync(source);
  writeFileSync(join(source, "run.json"), JSON.stringify({ runId: second }));
  writeFileSync(join(source, "image"), "locked");
  const stores = resolveRunStores(options.settings, stateDir, root, second, options.env);
  const { report } = await removeRuns({ ...options, run });
  const handle = fake.handle;
  let attempted = false;
  fake.handle = async (request) => {
    if (request["method"] === "DELETE" && request["path"].endsWith("/" + locked)) {
      attempted = true;
      await assert.rejects(pushRun(source, stores), { code: "storage_failed" });
    }
    return handle(request);
  };
  const result = await removeRuns({ ...options, apply: report });
  assert.ok(attempted && "removed" in result && result.removed.includes(locked));
  await pushRun(source, stores);
  assert.ok(await (await stores.media.open()).store.has(locked));
});

test("runs remove reports by ID and cutoff, then requires a person and preserves shared and library media", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "remove-")));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const store = (name: string) => ({
    uri: pathToFileURL(join(root, name)).href,
    auth: { kind: "local" },
  });
  writeSettings({
    storage: {
      store: { use: "library" },
      runs: { use: "archive" },
      stores: { library: store("library"), archive: store("archive") },
    },
  });
  async function runs(args: string[], code = 0) {
    const result = await cli(["runs", ...args, "--json"]);
    assert.equal(result.code, code, result.stdout);
    return JSON.parse(result.stdout);
  }
  const first = "r-0000000000000001",
    second = "r-0000000000000002";
  const unique = sha256Hex("unique"),
    shared = sha256Hex("shared");
  const blob = (hash: string, name = "archive") => join(root, name, "sha256", hash);
  mkdirSync(join(root, "library", "sha256"), { recursive: true });
  writeFileSync(blob(unique, "library"), "unique");
  for (const run of [first, second]) {
    const dir = join(root, "local", run);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "run.json"), JSON.stringify({ runId: run }));
    writeFileSync(join(dir, "common"), "shared");
    if (run === first) writeFileSync(join(dir, "exclusive"), "unique");
    await runs(["push", run, "--runs", join(root, "local")]);
  }
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 5000 });
  const list = async () =>
    (await runs(["list", "--remote"])).runs.map((r: { runId: string }) => r.runId);
  assert.deepEqual(await list(), [first, second]);
  const single = await runs(["remove", first]);
  assert.deepEqual(
    single.records.map((r: { runId: string }) => r.runId),
    [first],
  );
  assert.deepEqual(single.media, [{ hash: unique, size: 6 }]);
  const both = await runs(["remove", "--before", new Date().toISOString()]);
  assert.equal(both.records.length, 2);
  assert.deepEqual(
    new Set(both.media.map((m: { hash: string }) => m.hash)),
    new Set([unique, shared]),
  );
  const apply = ["remove", "--apply", single.report];
  const { error } = await runs(apply, 8);
  assert.equal(error.code, "confirmation_required");
  assert.deepEqual(await list(), [first, second]);
  assert.ok(existsSync(blob(unique)));
  const confirmed = await runCommand(
    confirmCommand,
    { id: error.confirmation.id },
    {
      settings: loadSettings(),
      log: () => {},
      prompt: {
        method: "tty",
        confirm: async (request) => request.body?.["report"] === single.report,
      },
    },
  );
  assert.equal(confirmed.exitCode, 0, confirmed.error?.message);
  const result = await runs(apply);
  assert.deepEqual(result.removed, [single.records[0].hash, unique]);
  assert.deepEqual(await list(), [second]);
  assert.equal(existsSync(blob(unique)), false);
  assert.ok(existsSync(blob(shared)) && existsSync(blob(unique, "library")));
});
