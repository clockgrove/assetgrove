import { stateDir, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  realpathSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { appendFile, chmod, cp, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { pathToFileURL } from "node:url";
import { PROFILE_PATH } from "../../src/init.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { cacheIndex, cachePut, cacheTrim, pin } from "../../src/storage-cache.ts";
import {
  addFetchExclude,
  dropFetchExclude,
  lfsEnsureHeld,
  lfsFetch,
  lfsFetchObjects,
  lfsHas,
  lfsLocalObject,
  lfsWritePointers,
  readFetchExclude,
} from "../../src/storage-lfs.ts";
import { loadReference } from "../../src/request.ts";
import { lfsMediaDir, lfsPullCommand, readMedia } from "../../src/library/lfs.ts";
import { evictVerified } from "../../src/commands/storage.ts";
import { readLibrary } from "../../src/library/maintain.ts";
import { loadSettings } from "../../src/settings.ts";
import { storageStatus } from "../../src/storage-status.ts";
import { EMPTY_STORAGE, fetchFromStore } from "../../src/storage.ts";
import { cli } from "../../src/testing/cli.ts";
import { git } from "../fixtures/git.ts";
import {
  fileStore,
  importAsset,
  sha,
  target as storageTarget,
} from "../fixtures/storage-target.ts";

const MEDIA = "assets/fern-idle.png";
const cacheObject = (hex: string) => join(stateDir, "storage", "cache", "sha256", hex);

type Run = Record<string, unknown> & { error?: { code: string } };

async function preparedAsset(redistribution: "yes" | "no") {
  const t = await storageTarget(redistribution, undefined, DIGITAL_SOURCE_TYPES.human);
  await t.handOff();
  return t;
}

async function copyAsset(source: Awaited<ReturnType<typeof preparedAsset>>) {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-storage-")));
  await cp(source.root, root, { recursive: true });
  const run = async (args: string[]) =>
    JSON.parse((await cli([...args, "--target", root, "--json"])).stdout) as Run;
  return { root, run, profile: source.profile };
}

let privateTemplate: ReturnType<typeof preparedAsset> | undefined;
async function privateAsset() {
  privateTemplate ??= preparedAsset("no");
  const t = await copyAsset(await privateTemplate);
  const { dir, storage } = fileStore(t.root);
  writeSettings({ storage });
  const bytes = await readFile(join(t.root, MEDIA));
  const hex = sha(bytes);
  return { ...t, dir, storage, bytes, hex, copy: join(dir, "sha256", hex) };
}

async function status(t: Awaited<ReturnType<typeof copyAsset>>, remote?: "--remote") {
  const result = await storageStatus(await readLibrary(t.profile, t.root), {
    targetDir: t.root,
    stateDir,
    settings: loadSettings().storage ?? EMPTY_STORAGE,
    remote: remote !== undefined,
  });
  assert.equal(result.remoteError, undefined);
  return { row: result.assets[0]!.files[0]!, cache: result.cache };
}

async function preparePublic() {
  const t = await preparedAsset("yes");
  const remote = `${t.root}-remote.git`;
  git(t.root, ["init", "-q", "--bare", remote]);
  git(t.root, ["remote", "add", "origin", pathToFileURL(remote).href]);
  assert.equal((await t.run(["library", "rebuild"])).error, undefined);
  git(t.root, ["lfs", "install", "--local"]);
  git(t.root, ["add", "-A"]);
  git(t.root, ["-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qm", "x"]);
  git(t.root, ["push", "-q", "origin", "HEAD"]);
  return { ...t, remote };
}

let publicTemplate: ReturnType<typeof preparePublic> | undefined;
async function publicAsset() {
  publicTemplate ??= preparePublic();
  const source = await publicTemplate;
  const t = await copyAsset(source);
  const remote = `${t.root}-remote.git`;
  await cp(source.remote, remote, { recursive: true });
  git(t.root, ["remote", "set-url", "origin", pathToFileURL(remote).href]);
  const bytes = await readFile(join(t.root, MEDIA));
  const hex = sha(bytes);
  const toPointer = async () => {
    const pointer = git(t.root, ["lfs", "pointer", `--file=${MEDIA}`]);
    await writeFile(join(t.root, MEDIA), pointer);
    await rm(join(t.root, ".git", "lfs", "objects"), { recursive: true, force: true });
  };
  return { ...t, remote, bytes, hex, toPointer };
}

// Unsigned picks of one fixture are the same bytes, so a pin or a cached copy from one test would
// answer for the next.
beforeEach(() => rm(join(stateDir, "storage"), { recursive: true, force: true }));

test("storage status --remote follows a private asset from not pushed to held to missing, and a store that forbids reading to denied", async (t) => {
  const a = await privateAsset();
  assert.equal((await status(a)).row.state, "hydrated");
  assert.deepEqual((await status(a, "--remote")).row.remote, "missing");
  assert.equal((await a.run(["storage", "push"])).error, undefined);
  assert.equal((await status(a, "--remote")).row.remote, "held");
  await rm(a.copy);
  assert.equal((await status(a, "--remote")).row.remote, "missing");
  if (process.platform === "win32" || process.getuid?.() === 0)
    return t.skip("cannot forbid reading here");
  await writeFile(a.copy, a.bytes);
  await chmod(join(a.dir, "sha256"), 0o000);
  try {
    assert.equal((await status(a, "--remote")).row.remote, "denied");
  } finally {
    await chmod(join(a.dir, "sha256"), 0o755);
  }
});

test("storage status gives a private file's size from its matching bytes when the card records none", async () => {
  const a = await privateAsset();
  const card = join(a.root, "assets", "fern-idle.md");
  const text = await readFile(card, "utf8");
  const stripped = text.replace(/, size: \d+ \}/, " }");
  assert.notEqual(stripped, text, "the card records a size to remove");
  await writeFile(card, stripped);
  assert.equal((await a.run(["storage", "push"])).error, undefined);
  const row = (await status(a, "--remote")).row;
  assert.deepEqual([row.state, row.remote, row.size], ["hydrated", "held", a.bytes.length]);
});

test("storage status gives a public asset's LFS state: hydrated and held, then a pointer once the local object is gone", async () => {
  const p = await publicAsset();
  const hydrated = (await status(p, "--remote")).row;
  assert.deepEqual(
    [hydrated.state, hydrated.cached, hydrated.remote, hydrated.sha256],
    ["hydrated", true, "held", p.hex],
  );
  await p.toPointer();
  const pointer = (await status(p)).row;
  assert.deepEqual([pointer.state, pointer.cached], ["pointer", false]);
});

test("a fetched private file lands in the machine cache, and a second clone fetches it from there with the store removed", async () => {
  const a = await privateAsset();
  assert.equal((await a.run(["storage", "push"])).error, undefined);
  const card = await readFile(join(a.root, "assets", "fern-idle.md"), "utf8");
  await rm(join(a.root, MEDIA));
  assert.ok(((await a.run(["storage", "fetch"]))["fetched"] as string[]).includes(MEDIA));
  assert.deepEqual(await readFile(cacheObject(a.hex)), a.bytes);
  assert.equal((await status(a)).row.cached, true);

  const b = await storageTarget("no", undefined, DIGITAL_SOURCE_TYPES.human);
  mkdirSync(join(b.root, "assets"));
  await writeFile(join(b.root, "assets", "fern-idle.md"), card);
  await rm(a.dir, { recursive: true });
  assert.ok(((await b.run(["storage", "fetch"]))["fetched"] as string[]).includes(MEDIA));
  assert.deepEqual(await readFile(join(b.root, MEDIA)), a.bytes);
});

test("bytes that do not hash to the card's sha256 are refused with storage_checksum before the cache or the working tree is written", async () => {
  const a = await privateAsset();
  assert.equal((await a.run(["storage", "push"])).error, undefined);
  await rm(join(a.root, MEDIA));
  await rm(join(stateDir, "storage", "cache"), { recursive: true, force: true });
  await writeFile(a.copy, "not the media");
  assert.equal((await a.run(["storage", "fetch"])).error?.code, "storage_checksum");
  assert.equal(existsSync(cacheObject(a.hex)), false);
  assert.equal(existsSync(join(a.root, MEDIA)), false);

  await writeFile(a.copy, a.bytes);
  assert.equal((await a.run(["storage", "fetch"])).error, undefined);
  await rm(join(a.root, MEDIA));
  await writeFile(cacheObject(a.hex), "corrupt");
  assert.equal((await a.run(["storage", "fetch"])).error?.code, "storage_checksum");
  assert.equal(existsSync(join(a.root, MEDIA)), false);
});

test("storage pin records the sha256 in pins.json and status shows it pinned until unpin", async () => {
  const a = await privateAsset();
  const pins = join(stateDir, "storage", "pins.json");
  assert.equal((await a.run(["storage", "pin", "fern-idle"])).error, undefined);
  assert.ok((await readFile(pins, "utf8")).includes(a.hex));
  assert.equal((await status(a)).row.pinned, true);
  assert.equal((await a.run(["storage", "unpin", "fern-idle"])).error, undefined);
  assert.equal((await readFile(pins, "utf8")).includes(a.hex), false);
  assert.equal((await status(a)).row.pinned, false);
});

test("status reports the cache's bytes, objects and limit, and doctor names the limit in its storage-cache prerequisite", async () => {
  const a = await privateAsset();
  await rm(join(stateDir, "storage", "cache"), { recursive: true, force: true });
  assert.equal((await a.run(["storage", "push"])).error, undefined);
  await rm(join(a.root, MEDIA));
  assert.equal((await a.run(["storage", "fetch"])).error, undefined);
  assert.deepEqual((await status(a)).cache, {
    bytes: a.bytes.length,
    objects: 1,
    maxBytes: null,
  });
  const limit = 123456789;
  writeSettings({ storage: { ...a.storage, cache: { maxBytes: limit } } });
  assert.equal((await status(a)).cache["maxBytes"], limit);
  const doctor = await a.run(["doctor"]);
  const rows = (doctor["prerequisites"] ?? doctor["checks"]) as Array<{
    id: string;
    status: string;
    detail: string;
  }>;
  const row = rows.find((r) => r.id === "storage-cache");
  assert.equal(row?.status, "ok");
  assert.ok(row?.detail.includes(String(limit)));
});

test("doctor --remote lists storage-cold for a private asset the store lacks, and nothing after the push", async () => {
  const a = await privateAsset();
  const cold = async () =>
    (
      (await a.run(["doctor", "--remote", "--profile", join(a.root, PROFILE_PATH)]))[
        "findings"
      ] as Array<{ code: string; path: string }>
    ).filter((f) => f.code === "storage-cold");
  assert.deepEqual(
    (await cold()).map((f) => f.path),
    [MEDIA],
  );
  assert.equal((await a.run(["storage", "push"])).error, undefined);
  assert.deepEqual(await cold(), []);
});

/** A selection delivering the public asset's version 1, and a function running deliver on it. */
async function delivery(p: Awaited<ReturnType<typeof publicAsset>>) {
  const selection = join(p.root, "selection.json");
  mkdirSync(join(p.root, "recipes"));
  await writeFile(
    join(p.root, "recipes", "same.json"),
    JSON.stringify({
      format: "assetgrove-recipe/1",
      steps: [{ op: "scale", params: { factor: 1 } }],
    }),
  );
  await writeFile(
    selection,
    JSON.stringify({
      format: "assetgrove-delivery/1",
      recipes: "recipes",
      items: [
        { asset: "assets/fern-idle.md", version: 1, recipe: "same", to: "out", name: "fern" },
      ],
    }),
  );
  const deliver = async (out: string) =>
    JSON.parse(
      (await cli(["deliver", "--selection", selection, "--out", `${p.root}-${out}`, "--json"]))
        .stdout,
    ) as Run;
  return deliver;
}

test("deliver fetches a public pointer under storage.fetch on-demand, and under explicit makes no network call and reports the missing object", async () => {
  const p = await publicAsset();
  const deliver = await delivery(p);
  await p.toPointer();
  const away = `${p.remote}-away`;
  await rename(p.remote, away);
  const explicit = await deliver("explicit-out");
  await rename(away, p.remote);
  const problems = (explicit["problems"] ?? []) as Array<{ code: string; message: string }>;
  assert.deepEqual(
    problems.map((x) => x.code),
    ["object_missing"],
  );
  assert.equal(problems[0]?.message.includes("fetching failed"), false);
  assert.deepEqual([...((explicit["fetched"] as string[] | undefined) ?? [])], []);
  assert.deepEqual(
    (await readFile(join(p.root, MEDIA), "utf8")).startsWith("version https://git-lfs"),
    true,
  );

  writeSettings({ storage: { fetch: "on-demand" } });
  const onDemand = await deliver("on-demand-out");
  assert.equal(onDemand.error, undefined, JSON.stringify(onDemand));
  assert.deepEqual(onDemand["fetched"], [join(p.root, MEDIA)]);
  // The object came into the LFS store; the working file and the configuration are as they were.
  assert.deepEqual(
    await readFile(
      join(p.root, ".git", "lfs", "objects", p.hex.slice(0, 2), p.hex.slice(2, 4), p.hex),
    ),
    p.bytes,
  );
  assert.equal(
    (await readFile(join(p.root, MEDIA), "utf8")).startsWith("version https://git-lfs"),
    true,
  );
});

const lfsObject = (root: string, hex: string) =>
  join(root, ".git", "lfs", "objects", hex.slice(0, 2), hex.slice(2, 4), hex);

test("status gives the recorded object's state apart from the working file: a removed file is missing and still cached, other bytes are matches false", async () => {
  const p = await publicAsset();
  await rm(join(p.root, MEDIA));
  const gone = (await status(p)).row;
  assert.deepEqual([gone.state, gone.cached, gone.sha256], ["missing", true, p.hex]);
  await writeFile(join(p.root, MEDIA), "other bytes");
  const other = (await status(p)).row;
  assert.deepEqual(
    [other.state, other.matches, other.cached, other.sha256],
    ["hydrated", false, true, p.hex],
  );
});

test("status lists a public asset's LFS-routed sidecar beside its media", async () => {
  const p = await publicAsset();
  await appendFile(
    join(p.root, ".gitattributes"),
    "*.sidecar filter=lfs diff=lfs merge=lfs -text\n",
  );
  await writeFile(join(p.root, "assets", "fern-idle.sidecar"), new Uint8Array([0, 1, 2, 3]));
  const r = await p.run(["storage", "status"]);
  const files = (r["assets"] as Array<{ files: Array<{ path: string; state: string }> }>)[0]!.files;
  assert.deepEqual(
    files.map((f) => [f.path, f.state]),
    [
      [MEDIA, "hydrated"],
      ["assets/fern-idle.sidecar", "hydrated"],
    ],
  );
});

test("a file:// LFS remote whose objects cannot be read answers denied, not missing", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0)
    return t.skip("cannot forbid reading here");
  const p = await publicAsset();
  const objects = join(p.remote, "lfs", "objects");
  await chmod(objects, 0o000);
  try {
    assert.equal((await status(p, "--remote")).row.remote, "denied");
  } finally {
    await chmod(objects, 0o755);
  }
});

test("a private card that records no storage files still lists its media from its origin's level", async () => {
  const a = await privateAsset();
  const cardPath = join(a.root, "assets", "fern-idle.md");
  const card = await readFile(cardPath, "utf8");
  await writeFile(cardPath, card.replace(/^storage: .*\n/m, ""));
  const { row } = await status(a);
  assert.deepEqual([row.state, row.sha256], ["hydrated", a.hex]);
});

test("doctor --remote keeps the public storage-cold findings beside an unset private store, each naming its own object", async () => {
  const p = await publicAsset();
  await (await importAsset(p.root, "moss", "no", DIGITAL_SOURCE_TYPES.human))();
  writeSettings({});
  await rm(join(p.remote, "lfs"), { recursive: true, force: true });
  const findings = (await p.run(["doctor", "--remote", "--profile", join(p.root, PROFILE_PATH)]))[
    "findings"
  ] as Array<{ code: string; path: string; correction: string }>;
  const cold = findings.filter((f) => f.code === "storage-cold");
  assert.deepEqual(
    cold.map((f) => f.path),
    [MEDIA],
  );
  assert.equal(cold[0]!.correction.includes(`git lfs push --object-id origin ${p.hex}`), true);
  assert.equal(cold[0]!.correction.includes("--all"), false);
  assert.equal(findings.filter((f) => f.code === "storage-remote-failed").length, 1);
});

test("a fetch served from the machine cache still needs a store named, and the cache is owner-only", async () => {
  const a = await privateAsset();
  assert.equal((await a.run(["storage", "push"])).error, undefined);
  await rm(join(a.root, MEDIA));
  assert.equal((await a.run(["storage", "fetch"])).error, undefined);
  if (process.platform !== "win32") {
    assert.equal(statSync(cacheObject(a.hex)).mode & 0o777, 0o600);
    assert.equal(statSync(join(stateDir, "storage", "cache", "sha256")).mode & 0o777, 0o700);
  }
  await rm(join(a.root, MEDIA));
  writeSettings({});
  assert.equal((await a.run(["storage", "fetch"])).error?.code, "storage_unset");
  assert.equal(existsSync(join(a.root, MEDIA)), false);
});

test("a batch with a good cache hit and a corrupt store copy leaves the cache index as it was", async () => {
  const state = await mkdtemp(join(tmpdir(), "assetgrove-cache-state-"));
  const good = new TextEncoder().encode("good bytes");
  const goodHex = sha(good);
  const badHex = sha(new TextEncoder().encode("wanted bytes"));
  cachePut(state, new Map([[goodHex, good]]), new Date("2026-01-01T00:00:00Z"));
  const index = join(state, "storage", "cache", "index.json");
  const before = await readFile(index, "utf8");
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-cache-batch-"));
  const store = {
    get: async () => new TextEncoder().encode("corrupt"),
  } as unknown as Parameters<typeof fetchFromStore>[0] extends () => {
    open(): Promise<{ store: infer S }>;
  }
    ? S
    : never;
  await assert.rejects(
    fetchFromStore(
      () => ({ open: async () => ({ store }) }),
      [
        { abs: join(dir, "good.bin"), sha256: goodHex },
        { abs: join(dir, "bad.bin"), sha256: badHex },
      ],
      () => {},
      state,
    ),
    (error: { code?: string }) => error.code === "storage_checksum",
  );
  assert.equal(await readFile(index, "utf8"), before);
  assert.equal(existsSync(join(dir, "good.bin")), false);
});

test("deliver on-demand refuses a corrupt local LFS object with storage_checksum and leaves the pointer", async () => {
  const p = await publicAsset();
  const deliver = await delivery(p);
  await p.toPointer();
  const pointer = await readFile(join(p.root, MEDIA));
  mkdirSync(join(lfsObject(p.root, p.hex), ".."), { recursive: true });
  await writeFile(lfsObject(p.root, p.hex), new Uint8Array(p.bytes.length));
  writeSettings({ storage: { fetch: "on-demand" } });
  const run = await deliver("corrupt-out");
  assert.equal(run.error?.code, "storage_checksum", JSON.stringify(run));
  assert.deepEqual(await readFile(join(p.root, MEDIA)), pointer);
  assert.equal(existsSync(`${p.root}-corrupt-out`), false);
});

test("storage pin refuses a pins.json it cannot read and leaves it as it was", async () => {
  const a = await privateAsset();
  const pins = join(stateDir, "storage", "pins.json");
  mkdirSync(join(stateDir, "storage"), { recursive: true });
  await writeFile(pins, "{ not json");
  try {
    assert.equal((await a.run(["storage", "pin", "fern-idle"])).error?.code, "storage_failed");
    assert.equal((await a.run(["storage", "status"])).error?.code, "storage_failed");
    assert.equal(await readFile(pins, "utf8"), "{ not json");
  } finally {
    await rm(pins, { force: true });
  }
});

/** A work tree with `assets/fern[1].png` and `assets/fern1.png` in LFS, pushed to a `file://` remote, and a pointer-only clone. */
async function lfsClone(...extras: string[]) {
  const base = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-lfs-literal-")));
  const run = (cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env) =>
    execFileSync("git", args, { cwd, encoding: "utf8", env });
  const remote = join(base, "remote.git");
  const work = join(base, "work");
  run(base, ["init", "-q", "--bare", remote]);
  run(base, ["init", "-q", work]);
  run(work, ["lfs", "install", "--local"]);
  await writeFile(join(work, ".gitattributes"), "*.png filter=lfs diff=lfs merge=lfs -text\n");
  mkdirSync(join(work, "assets"));
  const wanted = new TextEncoder().encode("bracketed");
  const other = new TextEncoder().encode("plain");
  await writeFile(join(work, "assets", "fern[1].png"), wanted);
  await writeFile(join(work, "assets", "fern1.png"), other);
  if (extras.length) mkdirSync(join(work, "art"));
  for (const extra of extras) {
    await writeFile(join(work, "art", extra), extra);
  }
  run(work, ["add", "-A"]);
  run(work, ["-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qm", "x"]);
  run(work, ["push", "-q", pathToFileURL(remote).href, "HEAD:refs/heads/main"]);
  const clone = join(base, "clone");
  run(base, ["clone", "-q", "-b", "main", pathToFileURL(remote).href, clone], {
    ...process.env,
    GIT_LFS_SKIP_SMUDGE: "1",
  });
  run(clone, ["lfs", "install", "--local"]);
  return { remote, clone, wanted: sha(wanted), other: sha(other) };
}

test("intake pulls literal paths with the suggested LFS command", async () => {
  const { clone, other } = await lfsClone("hero [final].png", "twig, bare.png");
  const { root } = await storageTarget("yes");
  for (const name of ["hero [final].png", "fern[1].png", "twig, bare.png"]) {
    const fern = name === "fern[1].png";
    const path = join(clone, fern ? "assets" : "art", name);
    const intake = () => cli(["intake", path, "--target", root, "--json"]);
    const refused = await intake();
    assert.equal(refused.code, 2);
    const message = JSON.parse(refused.stdout).error.message as string;
    const command = message.match(/`(git lfs pull -I "[^"]+" -X "")`/)?.[1];
    assert.ok(command, message);
    execFileSync(command, { cwd: clone, shell: true });
    const expected = fern ? "bracketed" : name;
    assert.equal(await readFile(path, "utf8"), expected);
    assert.equal(existsSync(lfsObject(clone, other)), false);
    const accepted = await intake();
    assert.equal(accepted.code, 0, accepted.stderr);
    assert.equal(JSON.parse(accepted.stdout).sha256, sha(Buffer.from(expected)));
  }
});

test("LFS advice for a reference escapes file syntax", async () => {
  const { clone } = await lfsClone("hero [1], bare.png");
  await assert.rejects(loadReference("art/hero [1], bare.png", "style", clone), (error: Error) =>
    error.message.includes('git lfs pull -I "art/hero \\[1\\]? bare.png" -X ""'),
  );
});

test("plain and folder LFS commands preserve their includes", async () => {
  const { clone } = await lfsClone();
  assert.equal(
    lfsPullCommand(join(clone, "assets", "fern1.png"), "file"),
    'git lfs pull -I "assets/fern1.png" -X ""',
  );
  const command = lfsPullCommand(join(clone, "assets", "**"), "pattern");
  assert.equal(command, 'git lfs pull -I "assets/**" -X ""');
  execFileSync(command, { cwd: clone, shell: true });
  assert.equal(await readFile(join(clone, "assets", "fern[1].png"), "utf8"), "bracketed");
  assert.equal(await readFile(join(clone, "assets", "fern1.png"), "utf8"), "plain");
});

test("folder pattern backslashes survive shell quoting", {
  skip: process.platform === "win32",
}, () => {
  const pattern = "bench/\\$HOME/**";
  const command = lfsPullCommand(pattern, "pattern");
  const include = execFileSync("sh", ["-c", `set -- ${command}; printf '%s' "$5"`], {
    encoding: "utf8",
  });
  assert.equal(include, pattern);
});

test("an on-demand LFS fetch of a path with wildcard characters takes that path only", async () => {
  const r = await lfsClone();
  lfsFetchObjects(r.clone, [{ rel: "assets/fern[1].png", oid: r.wanted }]);
  assert.equal(existsSync(lfsObject(r.clone, r.wanted)), true);
  assert.equal(existsSync(lfsObject(r.clone, r.other)), false);
  addFetchExclude(r.clone, ["assets/fern[1].png"]);
  lfsFetch(r.clone, [{ rel: "assets/fern[1].png", oid: r.wanted }]);
  assert.equal(await readFile(join(r.clone, "assets", "fern[1].png"), "utf8"), "bracketed");
  assert.equal(
    (await readFile(join(r.clone, "assets", "fern1.png"), "utf8")).startsWith("version "),
    true,
  );
  assert.deepEqual(readFetchExclude(r.clone), []);
});

test("a failed LFS fetch keeps the path in lfs.fetchexclude", async () => {
  const r = await lfsClone();
  addFetchExclude(r.clone, ["assets/fern1.png"]);
  const before = readFetchExclude(r.clone);
  await rename(r.remote, `${r.remote}-away`);
  assert.throws(
    () => lfsFetch(r.clone, [{ rel: "assets/fern1.png", oid: r.other }]),
    (error: { code?: string }) => error.code === "storage_failed",
  );
  assert.deepEqual(readFetchExclude(r.clone), before);
});

test("LFS presence sends credentials over https, from the endpoint itself too, and never over plain http to another host", async () => {
  const r = await lfsClone();
  const helper = "!f() { echo username=helper; echo password=secret; }; f";
  execFileSync("git", ["config", "credential.helper", helper], { cwd: r.clone });
  const seen = async (url: string) => {
    execFileSync("git", ["config", "lfs.url", url], { cwd: r.clone });
    let authorization: string | null = "unset";
    const fake = (async (_input: unknown, init?: RequestInit) => {
      authorization = new Headers(init?.headers).get("authorization");
      return new Response(JSON.stringify({ objects: [] }), { status: 200 });
    }) as typeof fetch;
    await lfsHas(r.clone, [{ oid: r.wanted, size: 9 }], { fetch: fake });
    return authorization as string | null;
  };
  const basic = (user: string, password: string) =>
    `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  assert.equal(await seen("https://lfs.example.test/repo"), basic("helper", "secret"));
  assert.equal(await seen("https://ci:token@lfs.example.test/repo"), basic("ci", "token"));
  assert.equal(await seen("http://lfs.example.test/repo"), null);
});

const remoteObject = (p: { remote: string; hex: string }) =>
  join(p.remote, "lfs", "objects", p.hex.slice(0, 2), p.hex.slice(2, 4), p.hex);
const clean = (root: string) => git(root, ["status", "--porcelain"]).trim() === "";

test("storage evict turns public media into a staged pointer, pushes the object, excludes the path and leaves git status clean", async () => {
  const p = await publicAsset();
  await rm(join(p.remote, "lfs"), { recursive: true, force: true });
  assert.equal(existsSync(remoteObject(p)), false);
  const r = await p.run(["storage", "evict", "fern-idle"]);
  assert.equal(r.error, undefined, JSON.stringify(r));
  assert.ok((r["evicted"] as string[]).includes(MEDIA));
  assert.equal(existsSync(remoteObject(p)), true);
  assert.equal((await status(p)).row.state, "pointer");
  assert.match(await readFile(join(p.root, MEDIA), "utf8"), /^version https:\/\/git-lfs/);
  assert.ok(git(p.root, ["config", "--get-all", "lfs.fetchexclude"]).includes(MEDIA));
  assert.ok(clean(p.root));
  assert.equal((await p.run(["storage", "evict", "nope"])).error?.code, "invalid_input");
  assert.deepEqual((await p.run(["storage", "evict", "fern-idle"]))["evicted"], []);
});

test("storage evict with storage.lfs.access read refuses an object the server lacks and sends nothing", async () => {
  const p = await publicAsset();
  writeSettings({ storage: { lfs: { access: "read" } } });
  await rm(join(p.remote, "lfs"), { recursive: true, force: true });
  assert.equal((await p.run(["storage", "evict", "fern-idle"])).error?.code, "storage_missing");
  assert.deepEqual(await readFile(join(p.root, MEDIA)), p.bytes);
  assert.equal(existsSync(remoteObject(p)), false);
});

test("storage evict refuses a pinned file, and pinning lifts the path from lfs.fetchexclude", async () => {
  const p = await publicAsset();
  addFetchExclude(p.root, [MEDIA]);
  assert.equal((await p.run(["storage", "pin", "fern-idle"])).error, undefined);
  assert.equal(readFetchExclude(p.root).length, 0);
  assert.equal((await p.run(["storage", "evict", "fern-idle"])).error?.code, "storage_pinned");
  assert.deepEqual(await readFile(join(p.root, MEDIA)), p.bytes);
  assert.deepEqual(readFetchExclude(p.root), []);
});

test("storage evict refuses a hydrated file whose bytes differ from the recorded sha256", async () => {
  const p = await publicAsset();
  await writeFile(join(p.root, MEDIA), "edited");
  assert.equal((await p.run(["storage", "evict", "fern-idle"])).error?.code, "storage_checksum");
  assert.equal(await readFile(join(p.root, MEDIA), "utf8"), "edited");
  assert.deepEqual(readFetchExclude(p.root), []);
});

test("an evicted public file stays a pointer through lfs pull and a branch switch, and storage fetch restores the same bytes", async () => {
  const p = await publicAsset();
  assert.equal((await p.run(["storage", "evict", "fern-idle"])).error, undefined);
  const pointers = async () => {
    const r = await p.run(["library", "check"]);
    assert.equal(r.error, undefined);
    return r["pointers"];
  };
  // Relative to the library root (assets/), as problems' files are.
  const expected = [{ file: "fern-idle.png", code: "lfs_pointer" }];
  // Right after the eviction, while the clone's LFS store still holds the object, and after it goes.
  assert.deepEqual(await pointers(), expected);
  await rm(join(p.root, ".git", "lfs", "objects"), { recursive: true, force: true });
  assert.deepEqual(await pointers(), expected);
  git(p.root, ["lfs", "pull"]);
  git(p.root, ["checkout", "-q", "-b", "other"]);
  git(p.root, ["checkout", "-q", "-"]);
  assert.deepEqual(await pointers(), expected);
  const r = await p.run(["storage", "fetch"]);
  assert.deepEqual(r["fetched"], [MEDIA]);
  assert.equal(sha(await readFile(join(p.root, MEDIA))), p.hex);
  assert.deepEqual(readFetchExclude(p.root), []);
  assert.equal((await p.run(["library", "check"]))["pointers"], undefined);
  assert.ok(clean(p.root));
});

test("storage evict of private media deletes the file only once the store holds it, and storage fetch restores it", async () => {
  const a = await privateAsset();
  const file = join(a.root, MEDIA);
  assert.equal((await a.run(["storage", "evict", "fern-idle"])).error?.code, "storage_missing");
  assert.deepEqual(await readFile(file), a.bytes);
  assert.equal((await a.run(["storage", "push"])).error, undefined);
  await writeFile(file, "edited");
  assert.equal((await a.run(["storage", "evict", "fern-idle"])).error?.code, "storage_checksum");
  assert.equal(await readFile(file, "utf8"), "edited");
  await writeFile(file, a.bytes);
  assert.deepEqual((await a.run(["storage", "evict", "fern-idle"]))["evicted"], [MEDIA]);
  assert.equal(existsSync(file), false);
  assert.deepEqual((await a.run(["storage", "fetch"]))["fetched"], [MEDIA]);
  assert.deepEqual(await readFile(file), a.bytes);
});

test("storage evict --cache frees unpinned objects the store holds, keeps pinned and unstored ones, prunes LFS and drops the git clone", async () => {
  const a = await privateAsset();
  git(a.root, [
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.test",
    "commit",
    "--allow-empty",
    "-qm",
    "initial",
  ]);
  await rm(join(stateDir, "storage"), { recursive: true, force: true });
  assert.equal((await a.run(["storage", "push"])).error, undefined);
  const obj = (text: string) => {
    const bytes = new TextEncoder().encode(text);
    return { bytes, hex: sha(bytes) };
  };
  const [held, pinned, lacking] = [obj("held"), obj("pinned"), obj("never pushed")];
  for (const o of [held, pinned]) {
    mkdirSync(join(a.dir, "sha256"), { recursive: true });
    await writeFile(join(a.dir, "sha256", o.hex), o.bytes);
  }
  cachePut(stateDir, new Map([held, pinned, lacking].map((o) => [o.hex, o.bytes])));
  pin(stateDir, [pinned.hex]);
  mkdirSync(join(stateDir, "storage", "git", "clone"), { recursive: true });
  const r = await a.run(["storage", "evict", "--cache"]);
  assert.equal(r.error, undefined, JSON.stringify(r));
  assert.deepEqual(r["released"], [held.hex]);
  assert.deepEqual(r["kept"], [lacking.hex]);
  assert.equal(r["gitClone"], true);
  assert.deepEqual(Object.keys(cacheIndex(stateDir)).sort(), [lacking.hex, pinned.hex].sort());
  assert.equal(existsSync(cacheObject(held.hex)), false);
  assert.equal(existsSync(cacheObject(lacking.hex)), true);
  assert.equal(existsSync(join(stateDir, "storage", "git")), false);
  const p = await publicAsset();
  assert.equal((await p.run(["storage", "evict", "--cache"]))["pruned"], true);
});

test("the cache limit drops the least recently used unpinned object the store holds, never a pinned one or one the store lacks", async () => {
  await rm(join(stateDir, "storage"), { recursive: true, force: true });
  const obj = (text: string) => ({
    bytes: new TextEncoder().encode(text),
    hex: sha(Buffer.from(text)),
  });
  const [a, b, c, d] = [obj("aaaa"), obj("bbbb"), obj("cccc"), obj("dddd")];
  const stored = new Set([a.hex]);
  const put = async (o: typeof a, at: number) => {
    cachePut(stateDir, new Map([[o.hex, o.bytes]]), new Date(at));
    return cacheTrim(stateDir, 8, async (hex) => stored.has(hex));
  };
  await put(a, 1000);
  pin(stateDir, [a.hex]);
  await put(b, 2000);
  assert.deepEqual(Object.keys(cacheIndex(stateDir)).sort(), [a.hex, b.hex].sort());
  // Over the limit, but the store holds no unpinned object: everything stays.
  assert.deepEqual(await put(c, 3000), []);
  assert.equal(existsSync(cacheObject(b.hex)), true);
  // Once the store holds b, the least recently used, it goes; c, which the store lacks, stays.
  stored.add(b.hex);
  assert.deepEqual(await put(d, 4000), [b.hex]);
  assert.equal(existsSync(cacheObject(a.hex)), true);
  assert.equal(existsSync(cacheObject(b.hex)), false);
  assert.equal(existsSync(cacheObject(c.hex)), true);
});

test("evict refuses a path with a comma before anything is sent, and LFS paths are relative to the work tree's root", async () => {
  const r = await lfsClone();
  const bytes = Buffer.from("comma");
  await assert.rejects(
    lfsEnsureHeld(r.clone, [{ rel: "assets/a,b.png", oid: sha(bytes), bytes }], "read-write"),
    (error: { code?: string }) => error.code === "storage_path_unsafe",
  );
  assert.equal(existsSync(lfsObject(r.clone, sha(bytes))), false);
  addFetchExclude(join(r.clone, "assets"), ["fern1.png"]);
  assert.deepEqual(readFetchExclude(r.clone), ["assets/fern1.png"]);
  dropFetchExclude(join(r.clone, "assets"), ["fern1.png"]);
  assert.deepEqual(readFetchExclude(r.clone), []);
  lfsFetch(join(r.clone, "assets"), [{ rel: "fern1.png", oid: r.other }]);
  assert.equal(await readFile(join(r.clone, "assets", "fern1.png"), "utf8"), "plain");
});

test("evict replaces a corrupt local LFS object with the verified bytes before pushing it", async () => {
  const p = await publicAsset();
  await rm(join(p.remote, "lfs"), { recursive: true, force: true });
  await writeFile(lfsObject(p.root, p.hex), new Uint8Array(p.bytes.length));
  const r = await p.run(["storage", "evict", "fern-idle"]);
  assert.equal(r.error, undefined, JSON.stringify(r));
  assert.equal(sha(await readFile(remoteObject(p))), p.hex);
});

test("evict refuses a sidecar Git has no matching LFS pointer for, and uploads nothing", async () => {
  const p = await publicAsset();
  await rm(join(p.remote, "lfs"), { recursive: true, force: true });
  const sidecar = join(p.root, "assets", "fern-idle.local.png");
  await writeFile(sidecar, "untracked sidecar");
  const r = await p.run(["storage", "evict", "fern-idle"]);
  assert.equal(r.error?.code, "storage_checksum", JSON.stringify(r));
  assert.equal(await readFile(sidecar, "utf8"), "untracked sidecar");
  assert.deepEqual(await readFile(join(p.root, MEDIA)), p.bytes);
  assert.equal(existsSync(join(p.remote, "lfs")), false);
  assert.deepEqual(readFetchExclude(p.root), []);
});

test("evict of private media refuses a symbolic link and a corrupt store copy, deleting nothing", async () => {
  const a = await privateAsset();
  const file = join(a.root, MEDIA);
  assert.equal((await a.run(["storage", "push"])).error, undefined);
  await writeFile(a.copy, new Uint8Array(a.bytes.length));
  assert.equal((await a.run(["storage", "evict", "fern-idle"])).error?.code, "storage_checksum");
  assert.deepEqual(await readFile(file), a.bytes);
  await writeFile(a.copy, a.bytes);
  // A storage.files entry through a symbolic link to a folder outside the library.
  const outside = `${a.root}-outside`;
  mkdirSync(outside);
  await writeFile(join(outside, "outside.png"), a.bytes);
  symlinkSync(outside, join(a.root, "assets", "link"));
  const card = join(a.root, "assets", "fern-idle.md");
  const text = await readFile(card, "utf8");
  const entry = `{ path: fern-idle.png, sha256: ${a.hex}, size: ${a.bytes.length} }`;
  assert.ok(text.includes(entry));
  await writeFile(
    card,
    text.replace(entry, `${entry}, { path: link/outside.png, sha256: ${a.hex} }`),
  );
  const r = await a.run(["storage", "evict", "fern-idle"]);
  assert.equal(r.error?.code, "storage_path_unsafe", JSON.stringify(r));
  assert.deepEqual(await readFile(join(outside, "outside.png")), a.bytes);
  assert.deepEqual(await readFile(file), a.bytes);
});

test("evict --cache keeps a pinned public object that git lfs prune would delete", async () => {
  const p = await publicAsset();
  for (const [k, v] of [
    ["lfs.fetchrecentrefsdays", "0"],
    ["lfs.fetchrecentcommitsdays", "0"],
    ["lfs.pruneoffsetdays", "0"],
    ["lfs.fetchrecentalways", "false"],
  ] as const)
    git(p.root, ["config", k, v]);
  await writeFile(join(p.root, MEDIA), "a newer version");
  git(p.root, ["add", "-A"]);
  git(p.root, ["-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qm", "y"]);
  git(p.root, ["push", "-q", "origin", "HEAD"]);
  await rm(join(stateDir, "storage"), { recursive: true, force: true });
  pin(stateDir, [p.hex]);
  try {
    const r = await p.run(["storage", "evict", "--cache"]);
    assert.equal(r["pruned"], true, JSON.stringify(r));
    assert.equal(sha(await readFile(lfsObject(p.root, p.hex))), p.hex);
  } finally {
    await rm(join(stateDir, "storage", "pins.json"), { force: true });
  }
  assert.equal((await p.run(["storage", "evict", "--cache"]))["pruned"], true);
  assert.equal(existsSync(lfsObject(p.root, p.hex)), false);
});

test("evict --cache keeps a pinned public object where lfs.storage puts Git LFS's objects", async () => {
  const p = await publicAsset();
  await rename(join(p.root, ".git", "lfs"), join(p.root, ".git", "alt-lfs"));
  git(p.root, ["config", "lfs.storage", "alt-lfs"]);
  const object = join(
    p.root,
    ".git",
    "alt-lfs",
    "objects",
    p.hex.slice(0, 2),
    p.hex.slice(2, 4),
    p.hex,
  );
  for (const [k, v] of [
    ["lfs.fetchrecentrefsdays", "0"],
    ["lfs.fetchrecentcommitsdays", "0"],
    ["lfs.pruneoffsetdays", "0"],
    ["lfs.fetchrecentalways", "false"],
  ] as const)
    git(p.root, ["config", k, v]);
  await writeFile(join(p.root, MEDIA), "a newer version");
  git(p.root, ["add", "-A"]);
  git(p.root, ["-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qm", "y"]);
  git(p.root, ["push", "-q", "origin", "HEAD"]);
  await rm(join(stateDir, "storage"), { recursive: true, force: true });
  pin(stateDir, [p.hex]);
  try {
    const r = await p.run(["storage", "evict", "--cache"]);
    assert.equal(r["pruned"], true, JSON.stringify(r));
    assert.equal(sha(await readFile(object)), p.hex);
  } finally {
    await rm(join(stateDir, "storage", "pins.json"), { force: true });
  }
});

/** The public media of `p` as evict's checks found it: its size and mtime when it hashed to its sha256. */
function checkedMedia(p: { root: string; hex: string; bytes: Buffer }) {
  const abs = join(p.root, MEDIA);
  const { size, mtimeMs, ctimeMs, ino, dev } = statSync(abs);
  return {
    file: { path: MEDIA, abs, sha256: p.hex, size, mtimeMs, ctimeMs, ino, dev },
    bytes: p.bytes,
  };
}

test("evict leaves a public file saved after its check alone and lists it as skipped", async () => {
  const p = await publicAsset();
  const checked = checkedMedia(p);
  await writeFile(join(p.root, MEDIA), "saved during the remote checks");
  assert.deepEqual(evictVerified(p.root, stateDir, [checked], []), {
    evicted: [],
    skipped: [MEDIA],
  });
  assert.equal(await readFile(join(p.root, MEDIA), "utf8"), "saved during the remote checks");
  assert.deepEqual(readFetchExclude(p.root), []);
});

test("evict skips a file pinned from another clone after its check, reading the pins again under the state lock", async () => {
  const p = await publicAsset();
  const checked = checkedMedia(p);
  pin(stateDir, [p.hex]);
  try {
    assert.deepEqual(evictVerified(p.root, stateDir, [checked], []), {
      evicted: [],
      skipped: [MEDIA],
    });
  } finally {
    await rm(join(stateDir, "storage", "pins.json"), { force: true });
  }
  assert.deepEqual(await readFile(join(p.root, MEDIA)), p.bytes);
  assert.deepEqual(readFetchExclude(p.root), []);
});

test("storage fetch verifies every public object before writing any private file", async () => {
  const p = await publicAsset();
  await (await importAsset(p.root, "moss", "no"))();
  const dir = `${p.root}-media-store`;
  writeSettings({
    storage: {
      store: { use: "media" },
      stores: { media: { uri: pathToFileURL(dir).href, auth: { kind: "local" } } },
    },
  });
  assert.equal((await p.run(["storage", "push"])).error, undefined);
  const moss = join(p.root, "assets", "moss-idle.png");
  await rm(moss);
  await rm(join(stateDir, "storage", "cache"), { recursive: true, force: true });
  await p.toPointer();
  mkdirSync(join(lfsObject(p.root, p.hex), ".."), { recursive: true });
  await writeFile(lfsObject(p.root, p.hex), new Uint8Array(p.bytes.length));
  assert.equal((await p.run(["storage", "fetch"])).error?.code, "storage_checksum");
  assert.equal(existsSync(moss), false);
});

/** A linked worktree of `p` whose own `git config --worktree` sets lfs.storage to `storage`. */
function linkedWorktree(p: { root: string }, storage: string) {
  const wt = `${p.root}-wt`;
  git(p.root, ["worktree", "add", "-q", wt]);
  git(p.root, ["config", "extensions.worktreeConfig", "true"]);
  git(wt, ["config", "--worktree", "lfs.storage", storage]);
  return { wt, media: join(p.root, ".git", storage, "objects") };
}

const objectIn = (media: string, hex: string) => join(media, hex.slice(0, 2), hex.slice(2, 4), hex);

test("a linked worktree's own lfs.storage, kept verbatim, is where its LFS objects are found", async () => {
  const p = await publicAsset();
  const { wt, media } = linkedWorktree(p, "wt-lfs  ");
  assert.equal(lfsMediaDir(wt), media);
  assert.equal(lfsMediaDir(p.root), join(p.root, ".git", "lfs", "objects"));
  mkdirSync(join(objectIn(media, p.hex), ".."), { recursive: true });
  await writeFile(objectIn(media, p.hex), p.bytes);
  await rm(join(p.root, ".git", "lfs"), { recursive: true, force: true });
  assert.equal(await lfsLocalObject(wt, p.hex), p.bytes.length);
});

test("a fetch in a linked worktree refuses a corrupt object in its own lfs.storage and writes nothing", async () => {
  const p = await publicAsset();
  const { wt, media } = linkedWorktree(p, "wt-lfs");
  await writeFile(join(wt, MEDIA), git(wt, ["lfs", "pointer", `--file=${MEDIA}`]));
  mkdirSync(join(objectIn(media, p.hex), ".."), { recursive: true });
  await writeFile(objectIn(media, p.hex), new Uint8Array(p.bytes.length));
  assert.throws(
    () => lfsFetch(wt, [{ rel: MEDIA, oid: p.hex }]),
    (error: { code?: string }) => error.code === "storage_checksum",
  );
  assert.ok((await readFile(join(wt, MEDIA), "utf8")).startsWith("version "));
});

test("readMedia reads a pointer's bytes from the folder lfs.storage names", async () => {
  const p = await publicAsset();
  await rename(join(p.root, ".git", "lfs"), join(p.root, ".git", "alt-lfs"));
  git(p.root, ["config", "lfs.storage", "alt-lfs"]);
  await writeFile(join(p.root, MEDIA), git(p.root, ["lfs", "pointer", `--file=${MEDIA}`]));
  const read = await readMedia(join(p.root, MEDIA));
  assert.equal(read.kind, "lfs-object");
});

test("storage fetch restores a staged pointer apart from the checked-out commit", async () => {
  const p = await publicAsset();
  const staged = Buffer.from("a staged version");
  await writeFile(join(p.root, MEDIA), staged);
  git(p.root, ["add", MEDIA]);
  git(p.root, ["lfs", "push", "--object-id", "origin", sha(staged)]);
  await writeFile(join(p.root, MEDIA), git(p.root, ["lfs", "pointer", `--file=${MEDIA}`]));
  git(p.root, ["add", MEDIA]);
  await rm(join(p.root, ".git", "lfs", "objects"), { recursive: true, force: true });
  addFetchExclude(p.root, [MEDIA]);
  lfsFetch(p.root, [{ rel: MEDIA, oid: sha(staged) }]);
  assert.deepEqual(await readFile(join(p.root, MEDIA)), staged);
});

test("storage evict --cache refuses a Git LFS whose prune lacks --verify-unreachable before releasing anything", async () => {
  const p = await publicAsset();
  const bin = join(`${p.root}-bin`);
  mkdirSync(bin);
  writeFileSync(
    join(bin, "git-lfs"),
    '#!/bin/sh\nif [ "$1" = version ]; then echo "git-lfs/3.4.1 (GitHub; linux amd64)"; exit 0; fi\nexit 127\n',
    { mode: 0o755 },
  );
  const object = new TextEncoder().encode("cached");
  cachePut(stateDir, new Map([[sha(object), object]]));
  // Git for Windows puts its bundled git-lfs ahead of PATH. Git checks its exec path first.
  const previous = process.env["GIT_EXEC_PATH"];
  process.env["GIT_EXEC_PATH"] = bin;
  let r: Run;
  try {
    assert.equal(git(p.root, ["lfs", "version"]).split(" ")[0], "git-lfs/3.4.1");
    r = await p.run(["storage", "evict", "--cache"]);
  } finally {
    if (previous === undefined) delete process.env["GIT_EXEC_PATH"];
    else process.env["GIT_EXEC_PATH"] = previous;
  }
  assert.equal(r.error?.code, "storage_failed", JSON.stringify(r));
  assert.equal(existsSync(cacheObject(sha(object))), true);
});

test("evict skips a file rewritten with the same bytes and mtime after its check", async () => {
  const p = await publicAsset();
  const checked = checkedMedia(p);
  const abs = join(p.root, MEDIA);
  await rm(abs);
  await writeFile(abs, p.bytes);
  utimesSync(abs, checked.file.mtimeMs / 1000, checked.file.mtimeMs / 1000);
  assert.deepEqual(evictVerified(p.root, stateDir, [checked], []), {
    evicted: [],
    skipped: [MEDIA],
  });
  assert.deepEqual(await readFile(abs), p.bytes);
});

test("a failed lfs.fetchexclude write puts the file's bytes back", async () => {
  const p = await publicAsset();
  const lock = join(p.root, ".git", "config.lock");
  await writeFile(lock, "");
  try {
    assert.throws(
      () =>
        lfsWritePointers(p.root, [
          { rel: MEDIA, oid: p.hex, size: p.bytes.length, bytes: p.bytes },
        ]),
      (error: { code?: string }) => error.code === "storage_failed",
    );
  } finally {
    await rm(lock, { force: true });
  }
  assert.deepEqual(await readFile(join(p.root, MEDIA)), p.bytes);
});

test("recovery after a failed stage leaves a file saved since its pointer was written", async () => {
  const p = await publicAsset();
  const abs = join(p.root, MEDIA);
  const lock = join(p.root, ".git", "index.lock");
  await writeFile(lock, "");
  try {
    assert.throws(() =>
      lfsWritePointers(p.root, [
        { rel: MEDIA, oid: p.hex, size: p.bytes.length, bytes: p.bytes },
        {
          rel: "assets/other.png",
          oid: "0".repeat(64),
          size: 1,
          // Asked after the first file's pointer is in place: the user saves that file meanwhile.
          unchanged: () => {
            writeFileSync(abs, "saved by the user");
            return false;
          },
        },
      ]),
    );
  } finally {
    await rm(lock, { force: true });
  }
  assert.equal(await readFile(abs, "utf8"), "saved by the user");
});

test("evict never writes through a link planted at a predictable temporary name", async () => {
  const p = await publicAsset();
  const outside = `${p.root}-outside.txt`;
  await writeFile(outside, "outside");
  symlinkSync(outside, join(p.root, `${MEDIA}.${process.pid}.tmp`));
  lfsWritePointers(p.root, [{ rel: MEDIA, oid: p.hex, size: p.bytes.length }]);
  assert.equal(await readFile(outside, "utf8"), "outside");
});

test("evict of private media refuses two records of one path with different hashes", async () => {
  const a = await privateAsset();
  const file = join(a.root, MEDIA);
  assert.equal((await a.run(["storage", "push"])).error, undefined);
  const other = Buffer.from("another version");
  await writeFile(join(a.dir, "sha256", sha(other)), other);
  const card = join(a.root, "assets", "fern-idle.md");
  const text = await readFile(card, "utf8");
  const entry = `{ path: fern-idle.png, sha256: ${a.hex}, size: ${a.bytes.length} }`;
  assert.ok(text.includes(entry));
  await writeFile(
    card,
    text.replace(entry, `${entry}, { path: fern-idle.png, sha256: ${sha(other)} }`),
  );
  const r = await a.run(["storage", "evict", "fern-idle"]);
  assert.equal(r.error?.code, "storage_checksum", JSON.stringify(r));
  assert.deepEqual(await readFile(file), a.bytes);
});
