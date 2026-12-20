import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runStoreSuite, StoreRegistry, StoreError } from "@clockgrove/grovestore";
import {
  createGitAdapter,
  filterAdvertised,
  gitStoreUri,
  gitVersionSupported,
  redactAddress,
} from "../../src/git-store.ts";
import { git } from "../fixtures/git.ts";

const NO_LAZY = { ...process.env, GIT_NO_LAZY_FETCH: "1" };
const folder = async () => realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-git-store-")));

async function bare(): Promise<string> {
  const dir = await folder();
  git(dir, ["init", "-q", "--bare", "-b", "main"]);
  return dir;
}

async function open(stateDir: string, store: string, uri = `git:${store}`) {
  const registry = new StoreRegistry({ builtIns: false }).registerAdapter(
    createGitAdapter(stateDir),
  );
  return registry.open(uri);
}

function clones(stateDir: string): string {
  const root = join(stateDir, "storage", "git");
  const [name] = execFileSync("ls", [root], { encoding: "utf8" }).split("\n");
  return join(root, name!);
}

function missingBlobs(clone: string): number {
  const out = execFileSync("git", ["rev-list", "--objects", "--all", "--missing=print"], {
    cwd: clone,
    env: NO_LAZY,
    encoding: "utf8",
  });
  return out.split("\n").filter((l) => l.startsWith("?")).length;
}

const blob = (n: string) => new TextEncoder().encode(`blob ${n}`);

test("the git adapter passes GroveStore's store suite", async () => {
  const report = await runStoreSuite({
    adapter: createGitAdapter(await folder()),
    uri: `git:${await bare()}`,
  });
  const failed = report.checks.filter((c) => c.status === "failed");
  assert.equal(report.passed, true, JSON.stringify(failed, null, 2));
  assert.deepEqual(failed, []);
});

test("a fetch and a push hydrate no blob that was not asked for", async () => {
  const store = await bare();
  const seed = await open(await folder(), store);
  const hashes = [];
  for (const n of ["a", "b", "c"]) hashes.push(await seed.put(blob(n)));

  const state = await folder();
  const reader = await open(state, store);
  for (const h of hashes) assert.equal(await reader.has(h), true);
  const clone = clones(state);
  assert.equal(missingBlobs(clone), 3);

  assert.deepEqual(await reader.get(hashes[1]!), blob("b"));
  assert.equal(missingBlobs(clone), 2);
  const present = (h: string) => {
    const oid = git(store, ["rev-parse", `main:sha256/${h}`]).trim();
    try {
      execFileSync("git", ["cat-file", "-e", oid], { cwd: clone, env: NO_LAZY, stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };
  assert.deepEqual(hashes.map(present), [false, true, false]);

  await reader.put(blob("d"));
  assert.equal(missingBlobs(clone), 2);
});

test("two pushes from two clones at once both land", async () => {
  const store = await bare();
  const [one, two] = [await open(await folder(), store), await open(await folder(), store)];
  const [x, y] = await Promise.all([one.put(blob("x")), two.put(blob("y"))]);
  const listing = git(store, ["ls-tree", "main", "sha256/"]);
  assert.ok(listing.includes(x) && listing.includes(y));
});

test("a host that refuses the push gives forbidden with its message and leaves main alone", {
  skip: process.platform === "win32",
}, async () => {
  const store = await bare();
  const state = await folder();
  const seeded = await open(state, store);
  await seeded.put(blob("seed"));
  const before = git(store, ["rev-parse", "main"]);
  const hook = join(store, "hooks", "pre-receive");
  writeFileSync(hook, '#!/bin/sh\necho "file exceeds 100 MiB" >&2\nexit 1\n');
  chmodSync(hook, 0o755);
  const bytes = blob("big");
  await assert.rejects(seeded.put(bytes), (e: unknown) => {
    assert.ok(e instanceof StoreError);
    assert.equal(e.kind, "forbidden");
    assert.match(e.message, /file exceeds 100 MiB/);
    return true;
  });
  assert.equal(git(store, ["rev-parse", "main"]), before);
});

test("gitVersionSupported reads Git's version line", () => {
  assert.equal(gitVersionSupported("git version 2.45.0"), true);
  assert.equal(gitVersionSupported("git version 2.44.9"), false);
  assert.equal(gitVersionSupported("git version 2.53.0.windows.1"), true);
});

test("a store path with a space or a percent sign is kept as written", async () => {
  const parent = await folder();
  for (const [name, uri] of [
    ["my store", (dir: string) => `git:${dir}`],
    ["art 100%41", gitStoreUri],
  ] as const) {
    const store = join(parent, name);
    mkdirSync(store);
    git(store, ["init", "-q", "--bare", "-b", "main"]);
    const written = await open(await folder(), store, uri(store));
    const hash = await written.put(blob(name));
    const read = await open(await folder(), store, uri(store));
    assert.deepEqual(await read.get(hash), blob(name));
    assert.match(git(store, ["ls-tree", "main", "sha256/"]), new RegExp(hash));
  }
});

test("a tag on an object not asked for brings no blob in", async () => {
  const store = await bare();
  const seed = await open(await folder(), store);
  const [wanted, other] = [await seed.put(blob("wanted")), await seed.put(blob("other"))];
  const otherOid = git(store, ["rev-parse", `main:sha256/${other}`]).trim();
  git(store, ["tag", "on-blob", otherOid]);
  git(store, ["branch", "side", "main"]);
  const state = await folder();
  const reader = await open(state, store);
  assert.deepEqual(await reader.get(wanted), blob("wanted"));
  const clone = clones(state);
  assert.equal(missingBlobs(clone), 1);
  assert.throws(() =>
    execFileSync("git", ["cat-file", "-e", otherOid], {
      cwd: clone,
      env: NO_LAZY,
      stdio: "ignore",
    }),
  );
  assert.equal(git(clone, ["tag", "--list"]).trim(), "");
});

test("a branch the remote deleted is not rebuilt from the cached clone", async () => {
  const store = await bare();
  const state = await folder();
  const writer = await open(state, store);
  const old = await writer.put(blob("old"));
  git(store, ["update-ref", "-d", "refs/heads/main"]);
  const fresh = await writer.put(blob("fresh"));
  const listing = git(store, ["ls-tree", "main", "sha256/"]);
  assert.ok(listing.includes(fresh));
  assert.ok(!listing.includes(old), listing);
});

test("a deferred store publishes every object in one update, and a refusal leaves main as it was", {
  skip: process.platform === "win32",
}, async () => {
  const store = await bare();
  const seeded = await open(await folder(), store);
  await seeded.put(blob("seed"));
  const before = git(store, ["rev-parse", "main"]);
  const hook = join(store, "hooks", "pre-receive");
  // Refuses an update whose new tree holds more than two objects: the second of two staged ones.
  writeFileSync(
    hook,
    '#!/bin/sh\nread old new ref\nn=$(git ls-tree "$new" sha256/ | wc -l)\nif [ "$n" -gt 2 ]; then echo "file exceeds 100 MiB" >&2; exit 1; fi\n',
  );
  chmodSync(hook, 0o755);
  const adapter = createGitAdapter(await folder(), { deferred: true });
  const deferred = await new StoreRegistry({ builtIns: false })
    .registerAdapter(adapter)
    .open(`git:${store}`);
  const one = await deferred.put(blob("one"));
  await deferred.put(blob("two"));
  assert.equal(await deferred.has(one), true);
  assert.equal(git(store, ["rev-parse", "main"]), before);
  await assert.rejects(adapter.publish(), (e: unknown) => {
    assert.ok(e instanceof StoreError);
    assert.equal(e.kind, "forbidden");
    assert.match(e.message, /file exceeds 100 MiB/);
    return true;
  });
  assert.equal(git(store, ["rev-parse", "main"]), before);
});

test("filterAdvertised reads the server's filter capability from a packet trace", async () => {
  const store = await bare();
  const trace = (allow: boolean, version: number) =>
    spawnSync(
      "git",
      [
        "-c",
        `protocol.version=${version}`,
        "ls-remote",
        "--upload-pack",
        `git -c uploadpack.allowFilter=${allow} upload-pack`,
        `file://${store}`,
      ],
      { env: { ...process.env, GIT_TRACE_PACKET: "1" }, encoding: "utf8" },
    ).stderr;
  for (const version of [0, 2]) {
    assert.equal(filterAdvertised(trace(true, version)), true, `protocol ${version}, allowed`);
    assert.equal(filterAdvertised(trace(false, version)), false, `protocol ${version}, refused`);
  }
});

test("redactAddress drops the password of a URL inside a store URI", () => {
  assert.equal(
    redactAddress("git:https://me:s3cret@git.example.test/x.git"),
    "git:https://me@git.example.test/x.git",
  );
  assert.equal(redactAddress("git:/srv/media.git"), "git:/srv/media.git");
});
