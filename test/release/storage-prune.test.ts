import { stateDir, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createS3Adapter, fileAdapter } from "@clockgrove/grovestore";
import { confirmCommand } from "../../src/commands/confirm.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { formMessage, type ConfirmRequest } from "../../src/confirm/prompt.ts";
import { appendVersion, emptyReview, writeReview } from "../../src/library/review.ts";
import { loadSettings } from "../../src/settings.ts";
import { openStore } from "../../src/storage.ts";
import { lfsPointerText } from "../../src/storage-lfs.ts";
import { cli } from "../../src/testing/cli.ts";
import { useStoreAdapters } from "../../src/testing/storage.ts";
import { KEYS, R2, SECRET, fakeS3 } from "../fixtures/fake-s3.ts";
import { bareGitTarget, git } from "../fixtures/git.ts";
import { fileStore, sha } from "../fixtures/storage-target.ts";

const remote = "git.example.test/studio/game";
const repositories = { [remote]: "private" };

async function repo() {
  const root = bareGitTarget(realpathSync(await mkdtemp(join(tmpdir(), "prune-"))));
  git(root, ["config", "user.name", "Fixture"]);
  git(root, ["config", "user.email", "fixture@example.test"]);
  return root;
}

function commit(root: string) {
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "fixture"]);
}

async function prune(root: string, args: string[] = [], code = 0) {
  const result = await cli(["storage", "prune", "--target", root, "--json", ...args], {
    env: { ...process.env, S3_ID: "ID", S3_SECRET: SECRET },
  });
  assert.equal(result.code, code, result.stdout);
  return JSON.parse(result.stdout);
}

async function confirm(root: string, report: string) {
  const { error } = await prune(root, ["--apply", report], 8);
  assert.equal(error.code, "confirmation_required");
  const asked: ConfirmRequest[] = [];
  const result = await runCommand(
    confirmCommand,
    { id: error.confirmation.id },
    {
      settings: loadSettings(),
      log: () => {},
      prompt: {
        method: "tty",
        confirm: async (request) => {
          asked.push(request);
          return true;
        },
      },
    },
  );
  assert.equal(result.exitCode, 0, result.error?.message);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.body?.["report"], report);
  return asked[0]!;
}

async function local() {
  const root = await repo();
  const { dir, storage } = fileStore(root);
  writeSettings({
    storage,
    delegation: { by: "dev:example", scopes: ["spend", "pick", "command"] },
  });
  await mkdir(join(dir, "sha256"), { recursive: true });
  async function put(text: string) {
    const hash = sha(Buffer.from(text));
    const path = join(dir, "sha256", hash);
    await writeFile(path, text);
    await utimes(path, 1, 1);
    return { hash, path };
  }
  return { root, storage, put };
}

test("a file prune report gives sizes, warns of unseen clones and leaves every object intact", async () => {
  const { root, put } = await local();
  const a = await put("a");
  const b = await put("bb");
  const report = await prune(root);
  assert.deepEqual([report.count, report.bytes, report.versioning], [2, 3, "off"]);
  assert.deepEqual(
    new Set(report.objects),
    new Set([
      { hash: a.hash, size: 1 },
      { hash: b.hash, size: 2 },
    ]),
  );
  assert.ok(report.warning.includes("forks") && report.warning.includes("outside clones"));
  assert.ok(existsSync(a.path) && existsSync(b.path));
});

test("a mapped clone's remote-tracking ancestor protects LFS, lock, storage files and review hashes", async () => {
  const { root, storage, put } = await local();
  const other = await repo();
  git(other, ["remote", "add", "origin", `https://${remote}.git`]);
  writeSettings({ storage: { ...storage, repositories } });
  const pointer = await put("pointer");
  const lock = await put("lock");
  const file = await put("file");
  const version = await put("version");
  const orphan = await put("orphan");
  const save = (name: string, text: string) =>
    writeFile(join(other, name), text.replaceAll("\n", "\r\n"));
  await save("media.bin", lfsPointerText(pointer.hash, 7));
  await save(
    "card.md",
    `---
type: Game Asset
format: assetgrove-card/1
title: Fixture
resource: card.bin
lock: { sha256: ${lock.hash} }
storage: { level: private, files: [{ path: other.bin, sha256: ${file.hash} }] }
---
`,
  );
  await save(
    "card.review.json",
    writeReview(
      appendVersion(emptyReview("card"), {
        sha256: version.hash,
        at: "2025-01-01T00:00:00Z",
      }),
    ),
  );
  commit(other);
  git(other, ["rm", "-q", "card.md", "card.review.json", "media.bin"]);
  commit(other);
  git(other, ["update-ref", "refs/remotes/origin/other", "HEAD"]);
  git(other, ["update-ref", "-d", "HEAD"]);
  assert.deepEqual((await prune(root, ["--repo", other])).objects, [
    { hash: orphan.hash, size: 6 },
  ]);
});

test("a local graft cannot hide a committed pointer from prune", async () => {
  const { root, put } = await local();
  const { hash } = await put("a");
  await writeFile(join(root, "media"), lfsPointerText(hash, 1));
  commit(root);
  await rm(join(root, "media"));
  commit(root);
  await mkdir(join(root, ".git", "info"), { recursive: true });
  await writeFile(join(root, ".git", "info", "grafts"), git(root, ["rev-parse", "HEAD"]));
  assert.deepEqual((await prune(root)).objects, []);
});

test("an AnnotationCollection path alias in JSONC does not block inventory", async () => {
  const { root, put } = await local();
  const { hash } = await put("a");
  await writeFile(join(root, "tsconfig.json"), '{"paths":{"AnnotationCollection":["src"]},}');
  commit(root);
  assert.deepEqual((await prune(root)).objects, [{ hash, size: 1 }]);
});

test("an LFS pointer without a trailing newline protects its object", async () => {
  const { root, put } = await local();
  const { hash } = await put("a");
  await writeFile(join(root, "media"), lfsPointerText(hash, 1).trimEnd());
  commit(root);
  assert.deepEqual((await prune(root)).objects, []);
});

test("a push URL or unfetched remote does not cover a mapped repository", async () => {
  const { root, storage } = await local();
  writeSettings({ storage: { ...storage, repositories } });
  git(root, ["remote", "add", "origin", "https://git.example.test/unrelated"]);
  git(root, ["remote", "set-url", "--push", "origin", `https://${remote}`]);
  git(root, ["remote", "add", "unfetched", `https://${remote}`]);
  const { error } = await prune(root, [], 2);
  assert.equal(error.code, "storage_failed");
  assert.ok(error.message.includes(remote));
});

test("prune names a missing mapped repository", async () => {
  const { root, storage } = await local();
  writeSettings({ storage: { ...storage, repositories } });
  const { error } = await prune(root, [], 2);
  assert.equal(error.code, "storage_failed");
  assert.ok(error.message.includes(remote));
});

test("only a person can confirm a permanent file deletion, even with headless settings and delegation", async (t) => {
  const { root, put } = await local();
  const a = await put("gone");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 1000 });
  const { report } = await prune(root);
  const request = await confirm(root, report);
  const { store, count, bytes, versioning, consequence } = request.body!;
  assert.deepEqual([store, count, bytes, versioning], ["media", 1, 4, "off"]);
  assert.ok(
    String(consequence).includes("permanent") && request.summary.includes(String(consequence)),
  );
  assert.ok(existsSync(a.path));
  assert.deepEqual((await prune(root, ["--apply", report])).removed, [a.hash]);
  assert.ok(!existsSync(a.path));
});

test("apply skips a new commit, a replacement and a write during reporting, and ignores unreported hashes", async (t) => {
  const { root, put } = await local();
  const live = await put("live");
  const replacement = await put("same");
  const newer = await put("newer");
  await utimes(newer.path, 4102444800, 4102444800);
  const orphan = await put("orphan");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 1000 });
  const { report } = await prune(root);
  await confirm(root, report);
  const later = await put("later");
  await rm(replacement.path);
  await put("same");
  await writeFile(join(root, "media"), lfsPointerText(live.hash, 4));
  commit(root);
  const applied = await prune(root, ["--apply", report]);
  assert.deepEqual(applied.removed, [orphan.hash]);
  assert.deepEqual(
    new Set(applied.skipped),
    new Set([
      { hash: live.hash, reason: "referenced" },
      { hash: replacement.hash, reason: "changed" },
      { hash: newer.hash, reason: "newer" },
    ]),
  );
  for (const object of [live, replacement, newer, later]) assert.ok(existsSync(object.path));
});

test("apply retains files published after the report boundary with an old mtime", async (t) => {
  const { root, put } = await local();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() - 1000 });
  const { hash, path } = await put("backdated");
  const { report } = await prune(root);
  await confirm(root, report);
  assert.deepEqual((await prune(root, ["--apply", report])).skipped, [{ hash, reason: "newer" }]);
  assert.ok(existsSync(path));
});

test("a pointer committed during the first S3 removal protects the next object", async (t) => {
  const root = await repo();
  const fake = fakeS3({ ID: {} });
  t.after(s3(fake));
  const first = Buffer.from("first");
  const next = Buffer.from("next");
  for (const bytes of [first, next]) fake.objects.set(`bucket/media/sha256/${sha(bytes)}`, bytes);
  const { report } = await prune(root);
  await confirm(root, report);
  const remove = fake.objects.delete.bind(fake.objects);
  t.mock.method(
    fake.objects,
    "delete",
    (key: string) => {
      writeFileSync(join(root, "media"), lfsPointerText(sha(next), next.length));
      commit(root);
      return remove(key);
    },
    { times: 1 },
  );
  const applied = await prune(root, ["--apply", report]);
  assert.deepEqual(applied.removed, [sha(first)]);
  assert.deepEqual(applied.skipped, [{ hash: sha(next), reason: "referenced" }]);
});

test("apply refuses a changed report before confirmation", async () => {
  const { root, put } = await local();
  const a = await put("a");
  const { report } = await prune(root);
  await writeFile(join(stateDir, "storage", "prune", `${report}.json`), "{}");
  assert.equal((await prune(root, ["--apply", report], 2)).error.code, "invalid_input");
  assert.ok(existsSync(a.path));
});

test("a read-only store allows a prune report but refuses removal", async () => {
  const { root, put } = await local();
  const a = await put("a");
  writeSettings({ storage: fileStore(root, { access: "read" }).storage });
  const { report } = await prune(root);
  assert.equal((await prune(root, ["--apply", report], 2)).error.code, "storage_denied");
  assert.ok(existsSync(a.path));
});

function s3(fake: ReturnType<typeof fakeS3>) {
  writeSettings({
    storage: {
      store: { use: "media" },
      stores: { media: { uri: R2, auth: { kind: "keys", env: KEYS } } },
    },
  });
  return useStoreAdapters([createS3Adapter({ requestHandler: fake })]);
}

test("prune reports denied S3 listing", async (t) => {
  t.after(s3(fakeS3({ ID: { forbid: ["ListObjectsV2"] } })));
  assert.equal((await prune(await repo(), [], 2)).error.code, "storage_denied");
});

test("versioned S3 keeps prior bytes and isolated refusals and excludes the runs prefix", async (t) => {
  const root = await repo();
  const saved = Buffer.from("saved");
  const locked = Buffer.from("locked");
  const run = Buffer.from("run");
  const key = (bytes: Buffer) => `bucket/media/sha256/${sha(bytes)}`;
  const fake = fakeS3({ ID: { forbidDelete: [key(locked)] } }, { versioned: true });
  t.after(s3(fake));
  fake.objects.set(key(locked), locked);
  fake.objects.set(key(saved), saved);
  fake.objects.set(`bucket/runs/sha256/${sha(run)}`, run);
  const { report, objects, versioning } = await prune(root);
  assert.equal(versioning, "on");
  assert.deepEqual(
    new Set(objects),
    new Set([
      { hash: sha(saved), size: saved.length },
      { hash: sha(locked), size: locked.length },
    ]),
  );
  assert.equal((await confirm(root, report)).body?.["versioning"], "on");
  const applied = await prune(root, ["--apply", report]);
  assert.deepEqual(applied.removed, [sha(saved)]);
  assert.deepEqual(applied.denied, [{ hash: sha(locked), code: "storage_denied" }]);
  assert.deepEqual(fake.versions.get(key(saved)), [saved]);
  assert.equal(fake.objects.has(key(saved)), false);
  assert.deepEqual(fake.objects.get(key(locked)), locked);
});

test("a pending GitHub prune approval still requires confirmation", async (t) => {
  const { root, storage } = await local();
  writeSettings({
    storage,
    githubApproval: { repository: "example/project", approvers: ["person"] },
  });
  const { report } = await prune(root);
  const cwd = process.cwd();
  process.chdir(root);
  t.after(() => process.chdir(cwd));
  t.mock.method(globalThis, "fetch", async () => Response.json([]));
  const result = await cli(["storage", "prune", "--apply", report, "--json"], {
    env: {
      PATH: process.env["PATH"],
      HOME: root,
      ASSETGROVE_CONFIG: process.env["ASSETGROVE_CONFIG"],
      ASSETGROVE_GITHUB_TOKEN: "github_pat_" + "a".repeat(40),
    },
  });
  assert.equal(result.code, 8, result.stdout);
  const { error } = JSON.parse(result.stdout);
  assert.equal(error.code, "confirmation_required");
  assert.equal(error.confirmation.github.repository, "example/project");
});

test("a blanket DeleteObject denial fails prune apply", async (t) => {
  const root = await repo();
  const fake = fakeS3({ ID: { forbid: ["DeleteObject"] } });
  t.after(s3(fake));
  for (const data of [Buffer.from("a"), Buffer.from("b")])
    fake.objects.set(`bucket/media/sha256/${sha(data)}`, data);
  const { report } = await prune(root);
  await confirm(root, report);
  assert.equal((await prune(root, ["--apply", report], 2)).error.code, "storage_denied");
});

test("a long store name keeps versioning and consequence visible in the prune form", async () => {
  const { root, storage } = await local();
  const use = "m".repeat(450);
  writeSettings({ storage: { store: { use }, stores: { [use]: storage.stores.media } } });
  const request = await confirm(root, (await prune(root)).report);
  for (const field of ["store", "versioning", "consequence"])
    assert.ok(formMessage(request).includes(String(request.body![field])));
});

for (const uri of ["az://account/container", "gs://bucket/media"]) {
  test(`cloud ${uri.trim()} prune confirms deletion and keeps a replacement`, async (t) => {
    const { root, storage, put } = await local();
    const file = new URL(storage.stores.media.uri);
    t.after(
      useStoreAdapters([
        { scheme: uri.slice(0, 2), open: (_, ctx) => fileAdapter.open(file, ctx) },
      ]),
    );
    const media = { uri, auth: { kind: "identity" } };
    writeSettings({ storage: { store: storage.store, stores: { media } } });
    const a = await put("old");
    const b = await put("replaced");
    const { report } = await prune(root);
    await confirm(root, report);
    await utimes(b.path, 2, 2);
    const { removed, skipped } = await prune(root, ["--apply", report]);
    assert.deepEqual(removed, [a.hash]);
    assert.deepEqual(skipped, [{ hash: b.hash, reason: "changed" }]);
    assert.ok(existsSync(b.path));
  });
}

test("Azure guarded deletion refuses unreported snapshots", async (t) => {
  const sdk = new URL("./prune-sdk.cjs", import.meta.url).href;
  const hooks = registerHooks({
    resolve(name, ctx, next) {
      return name === "@azure/storage-blob" ? { shortCircuit: true, url: sdk } : next(name, ctx);
    },
    load(url, ctx, next) {
      if (url !== sdk) return next(url, ctx);
      return {
        shortCircuit: true,
        format: "commonjs",
        source: `
        exports.StorageSharedKeyCredential = exports.BlobServiceClient = class {};
        exports.newPipeline = () => ({ factories: [] });
        exports.ContainerClient = class {
          getBlockBlobClient(name) { this.name = name; return this }
          async getProperties() { return { lastModified: new Date(1000), etag: '"v1"' } }
          async delete({conditions, deleteSnapshots}) {
            if (!this.name.startsWith("art work/sha256/") || conditions.ifMatch !== '"v1"') throw Error();
            if (this.name.endsWith("e") && !deleteSnapshots) throw Object.assign(Error(), {statusCode:409, code:"SnapshotsPresent"});
          }
        };
      `,
      };
    },
  });
  t.after(() => hooks.deregister());
  const media = {
    uri: "az://account/container/art%20work",
    auth: { kind: "accountKey", env: { accountKey: "S3_SECRET" } },
  };
  writeSettings({ storage: { store: { use: "media" }, stores: { media } } });
  const { store } = await openStore(loadSettings().storage!, stateDir, process.cwd(), {
    env: { S3_SECRET: SECRET },
  });
  const guard = { unchangedSince: { etag: '"v1"', modifiedAt: 1000 } };
  await assert.rejects(store.removeIf!("e".repeat(64), guard), { kind: "forbidden" });
  assert.deepEqual(await store.removeIf!("a".repeat(64), guard), { status: "removed" });
});
