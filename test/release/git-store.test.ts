import assert from "node:assert/strict";
import { chmodSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { StoreRegistry, StoreError } from "@clockgrove/grovestore";
import { createGitAdapter } from "../../src/git-store.ts";
import { git } from "../fixtures/git.ts";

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

const blob = (n: string) => new TextEncoder().encode(`blob ${n}`);

test("two pushes from two clones at once both land", async () => {
  const store = await bare();
  const [one, two] = [await open(await folder(), store), await open(await folder(), store)];
  const [x, y] = await Promise.all([one.put(blob("x")), two.put(blob("y"))]);
  const listing = git(store, ["ls-tree", "main", "sha256/"]);
  assert.ok(listing.includes(x) && listing.includes(y));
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
    return true;
  });
  assert.equal(git(store, ["rev-parse", "main"]), before);
});
