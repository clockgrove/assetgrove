import { stateDir, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { fileAdapter, STORE_ERROR_KINDS, StoreError } from "@clockgrove/grovestore";
import type { StoreAdapter } from "@clockgrove/grovestore";
import { planDelivery } from "../../src/delivery.ts";
import { PROFILE_PATH } from "../../src/init.ts";
import { parseCard } from "../../src/library/card.ts";
import { readLibrary } from "../../src/library/maintain.ts";
import { createLibraryReader } from "../../src/search/reader.ts";
import { importSheet, writeFamilies } from "../../src/sheet/import.ts";
import {
  fetchFromStore,
  openStore,
  overlappingRoots,
  pushToStore,
  resolveStore,
  storeErrorOf,
} from "../../src/storage.ts";
import type { StorageField } from "../../src/storage.ts";
import { cli } from "../../src/testing/cli.ts";
import { GAME, libraryProfile } from "../fixtures/library.ts";
import { git, gitTarget } from "../fixtures/git.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";

const MEDIA = "assets/fern-idle.png";
const PUBLIC_REMOTE = "https://git.example.test/studio/game.git";

/** A Git target with a synthetic third-party sheet imported under terms giving `redistribution`. */
async function target(redistribution: "yes" | "no", remote?: string) {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-storage-")));
  gitTarget(root);
  if (remote !== undefined) git(root, ["remote", "add", "origin", remote]);
  const profile = libraryProfile();
  profile.layout.media = "assets/{{spec.assetId}}-{{spec.animationFamily}}.{{output.extension}}";
  profile.layout.manifest = "manifests/{{spec.assetId}}-{{spec.animationFamily}}.json";
  mkdirSync(join(root, ".assetgrove"), { recursive: true });
  await writeFile(join(root, PROFILE_PATH), JSON.stringify(profile));
  const { importDir, grouping } = await importSheet({
    sheet: syntheticSheet().png,
    sheetPath: "synthetic.png",
    tool: "synthetic-editor",
    assetId: "fern",
    importsDir: join(root, "imports"),
    profile,
    origin: {
      kind: "third-party",
      evidence: "Synthetic download page.",
      source: "https://example.test/art/fern",
      terms: {
        commercial: "yes",
        modification: "yes",
        redistribution,
        reference: "yes",
        wording: "Synthetic supplier wording.",
      },
    },
    digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/digitalCapture",
  });
  const handOff = () =>
    writeFamilies({
      importDir,
      targetDir: root,
      grouping: {
        ...grouping,
        status: "confirmed",
        families: [{ name: "idle", frames: [1, 2, 3, 4], reason: "synthetic idle" }],
        unassigned: [],
      },
    });
  const card = async () => {
    const path = join(root, "assets", "fern-idle.md");
    return parseCard(await readFile(path, "utf8"), path).data;
  };
  const run = async (args: string[]) => {
    const r = await cli([...args, "--target", root, "--json"]);
    return JSON.parse(r.stdout) as Record<string, unknown> & { error?: { code: string } };
  };
  return { root, profile, handOff, card, run };
}

function publicSettings(): void {
  writeSettings({
    storage: { repositories: { "git.example.test/studio/game": "public" } },
  });
}

test("an asset is private when its terms withhold redistribution, Git ignores its media, and its level only gets stricter", async () => {
  const open = await target("yes");
  await open.handOff();
  assert.equal((await open.card())["storage"], undefined);
  assert.throws(() => git(open.root, ["check-ignore", MEDIA]));
  // public on a public asset changes nothing; raising it takes the binary files beside the media.
  assert.equal(
    (await open.run(["storage", "set", "fern-idle", "--level", "public"])).error,
    undefined,
  );
  assert.equal((await open.card())["storage"], undefined);
  assert.throws(() => git(open.root, ["check-ignore", MEDIA]));
  await writeFile(join(open.root, "assets", "fern-idle.png.c2pa"), new Uint8Array([0, 1, 2]));
  assert.equal(
    (await open.run(["storage", "set", "fern-idle", "--level", "private"])).error,
    undefined,
  );
  assert.deepEqual(
    ((await open.card())["storage"] as StorageField).files?.map((f) => f.path),
    ["fern-idle.png", "fern-idle.png.c2pa"],
  );
  assert.equal(git(open.root, ["check-ignore", `${MEDIA}.c2pa`]).trim(), `${MEDIA}.c2pa`);

  const t = await target("no");
  await t.handOff();
  const storage = (await t.card())["storage"] as StorageField;
  const media = await readFile(join(t.root, MEDIA));
  assert.equal(storage.level, "private");
  assert.ok(
    storage.files?.some(
      (f) =>
        f.path === "fern-idle.png" && f.sha256 === createHash("sha256").update(media).digest("hex"),
    ),
  );
  assert.equal(git(t.root, ["check-ignore", MEDIA]).trim(), MEDIA);

  assert.equal(
    (await t.run(["storage", "set", "fern-idle", "--level", "public"])).error?.code,
    "storage_level_looser",
  );
  assert.equal((await t.run(["storage", "set", "fern-idle", "--level", "local"])).error, undefined);
  assert.equal(((await t.card())["storage"] as StorageField).level, "local");
  const state = await readLibrary(t.profile, t.root);
  assert.deepEqual([state.problems, state.needsRebuild], [[], []]);
});

test("private media goes to a Git store on the local disk, and a checkout without it fetches and verifies it", async () => {
  const t = await target("no");
  const store = join(t.root, "..", `${t.root.split(/[\\/]/).at(-1)}-store.git`);
  git(t.root, ["init", "-q", "--bare", store]);
  writeSettings({ storage: { store } });
  await t.handOff();
  const bytes = await readFile(join(t.root, MEDIA));
  const hex = createHash("sha256").update(bytes).digest("hex");
  assert.ok(((await t.run(["storage", "push"]))["pushed"] as string[]).includes(hex));

  await rm(join(t.root, MEDIA));
  assert.ok(((await t.run(["storage", "fetch"]))["fetched"] as string[]).includes(MEDIA));
  assert.deepEqual(await readFile(join(t.root, MEDIA)), bytes);

  // A store copy that is not the card's bytes is refused and never written.
  const clone = `${store}-clone`;
  git(t.root, ["clone", "-q", "-b", "main", store, clone]);
  await writeFile(join(clone, "sha256", hex), "not the media");
  git(clone, ["-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qam", "x"]);
  git(clone, ["push", "-q", "origin", "HEAD:main"]);
  await rm(join(t.root, MEDIA));
  assert.equal((await t.run(["storage", "fetch"])).error?.code, "storage_checksum");
  assert.equal(existsSync(join(t.root, MEDIA)), false);
});

test("a card's storage path that leaves the library is never fetched to", async () => {
  const t = await target("no");
  const store = join(t.root, "..", `${t.root.split(/[\\/]/).at(-1)}-store.git`);
  git(t.root, ["init", "-q", "--bare", store]);
  writeSettings({ storage: { store } });
  await t.handOff();
  assert.equal((await t.run(["storage", "push"])).error, undefined);
  const cardPath = join(t.root, "assets", "fern-idle.md");
  const outside = `${t.root.split(/[\\/]/).at(-1)}-outside.bin`;
  await writeFile(
    cardPath,
    (await readFile(cardPath, "utf8")).replace("path: fern-idle.png", `path: ../../${outside}`),
  );
  assert.equal((await t.run(["storage", "fetch"])).error?.code, "storage_path_unsafe");
  assert.equal(existsSync(join(t.root, "..", outside)), false);
});

test("private media is never pushed to a store the settings call public or to the game's own remote", async () => {
  const t = await target("no", PUBLIC_REMOTE);
  await t.handOff();
  writeSettings({
    storage: {
      store: "https://git.example.test/studio/art.git",
      repositories: { "git.example.test/studio/art": "public" },
    },
  });
  assert.equal((await t.run(["storage", "push"])).error?.code, "restricted_media_public");
  writeSettings({ storage: { store: PUBLIC_REMOTE } });
  assert.equal((await t.run(["storage", "push"])).error?.code, "restricted_media_public");
});

test("restricted media is never written into a repository the settings call public", async () => {
  const t = await target("no", PUBLIC_REMOTE);
  publicSettings();
  await assert.rejects(
    t.handOff(),
    (e) => (e as { code?: string }).code === "restricted_media_public",
  );
  assert.equal(existsSync(join(t.root, MEDIA)), false);
  assert.equal(existsSync(join(t.root, "assets", "fern-idle.md")), false);
});

test("doctor finds restricted media tracked in a repository the settings call public", async () => {
  const t = await target("no", PUBLIC_REMOTE);
  await t.handOff();
  git(t.root, ["add", "-f", "--", MEDIA]);
  // A card handed off before it recorded a level is checked from its origin's terms.
  const cardPath = join(t.root, "assets", "fern-idle.md");
  await writeFile(cardPath, (await readFile(cardPath, "utf8")).replace(/^storage: .*\n/m, ""));
  const findings = async () =>
    (
      (await t.run(["doctor", "--profile", join(t.root, PROFILE_PATH)]))["findings"] as Array<{
        code: string;
        path: string;
      }>
    )
      .filter((f) => f.code === "restricted-media-tracked")
      .map((f) => f.path);
  assert.deepEqual(await findings(), []);
  publicSettings();
  assert.deepEqual(await findings(), [MEDIA]);
});

test("search, review, the asset tree and delivery read a restricted asset's media as they read a public one", async () => {
  const t = await target("no");
  await t.handOff();
  const media = await readFile(join(t.root, MEDIA));
  const hex = createHash("sha256").update(media).digest("hex");
  const card = join(t.root, "assets", "fern-idle.md");
  const reader = await createLibraryReader({
    dir: t.root,
    stateDir,
    settings: { folders: [], candidates: false },
  });
  const hit = (await reader.list()).find((item) => item.id === "fern-idle");
  assert.deepEqual([hit?.mediaStatus, hit?.mediaSha256], ["available", hex]);
  const reviewed = await cli(["review", card, "--comment", "edge is soft", "--json"]);
  assert.equal(reviewed.code, 0);
  const read = await t.run(["cat", `asset://${GAME}/fern-idle/image/full`]);
  const contents = read["contents"] as Array<{ blob?: string }>;
  assert.deepEqual(Buffer.from(contents[0]?.blob ?? "", "base64"), media);
  mkdirSync(join(t.root, "recipes"));
  await writeFile(
    join(t.root, "recipes", "same.json"),
    JSON.stringify({
      format: "assetgrove-recipe/1",
      steps: [{ op: "scale", params: { factor: 1 } }],
    }),
  );
  const selection = join(t.root, "selection.json");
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
  const delivered = await planDelivery({
    selection,
    out: join(t.root, "..", "delivered"),
    preview: true,
  });
  assert.deepEqual(delivered.problems, []);
  assert.equal(delivered.manifest.items[0]?.mezzanine.sha256, hex);
});

/** Settings for a `file` store in a fresh folder beside the target, named `media`. */
function fileStore(root: string, extra: { access?: "read" } = {}) {
  const dir = `${root}-media-store`;
  return {
    dir,
    storage: {
      store: { use: "media" },
      stores: { media: { uri: pathToFileURL(dir).href, ...extra } },
    },
  };
}

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

test("private media round-trips through a file store and a Git-address store, writing the same card, review record and .gitignore", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const written: Record<string, string[]> = {};
  const masked: Record<string, string[]> = {};
  for (const kind of ["file", "git"]) {
    const a = await target("no");
    const b = await target("no");
    const store = fileStore(a.root);
    if (kind === "git") {
      git(a.root, ["init", "-q", "--bare", store.dir]);
      writeSettings({ storage: { store: store.dir } });
    } else writeSettings({ storage: store.storage });
    await a.handOff();
    const bytes = await readFile(join(a.root, MEDIA));
    written[kind] = await Promise.all(
      ["assets/fern-idle.md", "assets/fern-idle.review.json", ".gitignore"].map((f) =>
        readFile(join(a.root, f), "utf8"),
      ),
    );
    // Only what differs per hand-off is masked: the signed media's hash, and the review record's run id, provenance hash and annotation id.
    masked[kind] = written[kind]!.map((text) =>
      text
        .replaceAll(sha(bytes), "<sha256>")
        .replace(/"(run|provenanceSha256|id)":"[^"]*"/g, '"$1":"-"'),
    );
    const pushed = await a.run(["storage", "push"]);
    assert.ok(
      (pushed["pushed"] as string[] | undefined)?.includes(sha(bytes)),
      JSON.stringify(pushed),
    );
    mkdirSync(join(b.root, "assets"));
    for (const [i, name] of ["assets/fern-idle.md", "assets/fern-idle.review.json"].entries()) {
      await writeFile(join(b.root, name), written[kind]![i]!);
    }
    const got = await b.run(["storage", "fetch"]);
    assert.ok((got["fetched"] as string[] | undefined)?.includes(MEDIA), JSON.stringify(got));
    const fetched = await readFile(join(b.root, MEDIA));
    assert.deepEqual(fetched, bytes);
    const files = ((await b.card())["storage"] as StorageField).files ?? [];
    assert.equal(files.find((f) => f.path === "fern-idle.png")?.sha256, sha(fetched));
  }
  assert.deepEqual(masked["file"], masked["git"]);
});

test("a fetch from a file store reads only the objects asked for", async () => {
  const t = await target("no");
  const { dir, storage } = fileStore(t.root);
  writeSettings({ storage });
  const calls: string[] = [];
  const counting: StoreAdapter = {
    scheme: "file",
    open: async (uri, context) => {
      const backend = await fileAdapter.open(uri, context);
      return Object.fromEntries(
        Object.entries(backend).map(([op, fn]) => [
          op,
          (...args: unknown[]) => {
            calls.push(`${op}:${String(args[0])}`);
            return (fn as (...a: unknown[]) => unknown)(...args);
          },
        ]),
      ) as unknown as typeof backend;
    },
  };
  const settings = {
    repositories: {},
    ...{
      store: storage.store,
      stores: { media: { uri: storage.stores.media.uri, access: "read-write" as const } },
    },
  };
  const opened = await openStore(settings, stateDir, t.root, { adapters: [counting] });
  const [wanted] = await Promise.all(
    ["one", "two", "three"].map((n) => opened.store.put(Buffer.from(n))),
  );
  calls.length = 0;
  const abs = join(t.root, "fetched.bin");
  await fetchFromStore(async () => opened, [{ abs, sha256: wanted! }]);
  assert.deepEqual(calls, [`get:${wanted}`]);
  assert.equal(existsSync(dir), true);
});

test("storage whoami names a file store's identity, auth and each operation's state", async () => {
  const t = await target("no");
  writeSettings({ storage: fileStore(t.root).storage });
  const out = (await t.run(["storage", "whoami"])) as {
    identity: unknown;
    auth: unknown;
    operations: Record<string, unknown>;
  };
  assert.ok(typeof out.identity === "string" && out.identity !== "");
  assert.equal(out.auth, "local");
  assert.deepEqual(out.operations["put"], { state: "allowed", learnedBy: "probe" });
  assert.deepEqual(Object.keys(out.operations).sort(), [
    "get",
    "has",
    "list",
    "put",
    "remove",
    "share",
  ]);
});

test("a store that forbids reading is storage_denied, and an absent object is storage_missing", async (t) => {
  const a = await target("no");
  const { dir, storage } = fileStore(a.root);
  writeSettings({ storage });
  await a.handOff();
  const bytes = await readFile(join(a.root, MEDIA));
  await rm(join(a.root, MEDIA));
  assert.equal((await a.run(["storage", "fetch"])).error?.code, "storage_missing");
  if (process.platform === "win32" || process.getuid?.() === 0)
    return t.skip("cannot forbid reading here");
  await writeFile(join(a.root, MEDIA), bytes);
  assert.equal((await a.run(["storage", "push"])).error, undefined);
  await rm(join(a.root, MEDIA));
  await chmod(join(dir, "sha256"), 0o000);
  try {
    assert.equal((await a.run(["storage", "fetch"])).error?.code, "storage_denied");
  } finally {
    await chmod(join(dir, "sha256"), 0o755);
  }
});

test("a store declared read refuses a push before it is touched", async () => {
  const t = await target("no");
  const { dir, storage } = fileStore(t.root, { access: "read" });
  writeSettings({ storage });
  await t.handOff();
  assert.equal((await t.run(["storage", "push"])).error?.code, "storage_denied");
  assert.equal(existsSync(dir), false);
});

test("settings with nested storage folders or an unserved scheme are refused", async () => {
  const t = await target("no");
  await t.handOff();
  const nested = join(stateDir, "media");
  writeSettings({
    storage: { store: { use: "m" }, stores: { m: { uri: pathToFileURL(nested).href } } },
  });
  assert.equal((await t.run(["storage", "push"])).error?.code, "settings_invalid");
  writeSettings({
    storage: { store: { use: "m" }, stores: { m: { uri: "ftp://example.test/x" } } },
  });
  const refused = (await t.run(["storage", "push"])).error as { code: string; message: string };
  assert.equal(refused.code, "settings_invalid");
  assert.ok(refused.message.includes("file") && refused.message.includes("git"));
});

test("a store's error kinds map to Assetgrove's codes", () => {
  const expected: Record<string, string> = {
    not_found: "storage_missing",
    hash_mismatch: "storage_checksum",
    forbidden: "storage_denied",
    unauthenticated: "storage_unauthenticated",
    credential_failed: "storage_unauthenticated",
    expired: "storage_expired",
    unavailable: "storage_failed",
    unsupported: "storage_failed",
    invalid_input: "settings_invalid",
    unknown_scheme: "settings_invalid",
  };
  assert.deepEqual(
    STORE_ERROR_KINDS.map(
      (k) => (storeErrorOf(new StoreError(k, "x")) as unknown as { code: string }).code,
    ),
    STORE_ERROR_KINDS.map((k) => expected[k]),
  );
  const plain = new Error("x");
  assert.equal(storeErrorOf(plain), plain);
});

test("a new store under a symlink to the state directory, or in a child named ..media, overlaps it", async (t) => {
  const base = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-roots-")));
  const state = join(base, "state");
  mkdirSync(state);
  const settings = (uri: string) => ({
    repositories: {},
    store: { use: "m" },
    stores: { m: { uri, access: "read-write" as const } },
  });
  const pair = [["stateDir", "stores.m"]];
  assert.deepEqual(
    overlappingRoots(settings(pathToFileURL(join(state, "..media")).href), state),
    pair,
  );
  assert.deepEqual(
    overlappingRoots(settings(pathToFileURL(join(base, "state-media")).href), state),
    [],
  );
  if (process.platform === "win32") return t.skip("no symlinks here");
  symlinkSync(state, join(base, "alias"));
  const aliased = settings(pathToFileURL(join(base, "alias", "new", "media")).href);
  assert.deepEqual(overlappingRoots(aliased, state), pair);
});

test("a store's scheme is read in any case: GIT: names a git store, refused when public", () => {
  const settings = {
    repositories: { "git.example.test/studio/game": "public" as const },
    store: { use: "m" },
    stores: { m: { uri: `GIT:${PUBLIC_REMOTE}`, access: "read-write" as const } },
  };
  assert.throws(
    () => resolveStore(settings, stateDir, tmpdir()),
    (e: unknown) => (e as { code?: string }).code === "restricted_media_public",
  );
});

test("a store declared read is refused before its adapter opens", async () => {
  const t = await target("no");
  await t.handOff();
  writeSettings({
    storage: { store: { use: "m" }, stores: { m: { uri: "s3://bucket/media", access: "read" } } },
  });
  assert.equal((await t.run(["storage", "push"])).error?.code, "storage_denied");
  let opened = false;
  const watching: StoreAdapter = {
    scheme: "watch",
    open: () => {
      opened = true;
      throw new StoreError("unavailable", "opened");
    },
  };
  const settings = {
    repositories: {},
    store: { use: "m" },
    stores: { m: { uri: "watch://x", access: "read" as const } },
  };
  const abs = join(t.root, MEDIA);
  await assert.rejects(
    pushToStore(
      () => resolveStore(settings, stateDir, t.root, { adapters: [watching] }),
      [{ abs, sha256: sha(await readFile(abs)) }],
    ),
    (e: unknown) => (e as { code?: string }).code === "storage_denied",
  );
  assert.equal(opened, false);
});

test("storage whoami never prints a password in the store's address", async () => {
  const t = await target("no");
  writeSettings({
    storage: {
      store: { use: "m" },
      stores: { m: { uri: "git:https://me:s3cret@git.example.test/studio/art.git" } },
    },
  });
  const r = await cli(["storage", "whoami", "--target", t.root, "--json"]);
  assert.ok(!r.stdout.includes("s3cret") && !r.stderr.includes("s3cret"), r.stdout);
  assert.equal(
    (JSON.parse(r.stdout) as { uri: string }).uri,
    "git:https://me@git.example.test/studio/art.git",
  );
});

test("a file changed while it is pushed is storage_checksum and is never stored", async () => {
  const t = await target("no");
  const { storage } = fileStore(t.root);
  const abs = join(t.root, "changing.bin");
  await writeFile(abs, "card bytes");
  const changing: StoreAdapter = {
    scheme: "file",
    open: async (uri, context) => {
      const backend = await fileAdapter.open(uri, context);
      return Object.assign(Object.create(backend) as typeof backend, {
        has: async (hash: string) => {
          await writeFile(abs, "other bytes");
          return backend.has(hash);
        },
      });
    },
  };
  const settings = {
    repositories: {},
    store: storage.store,
    stores: { media: { uri: storage.stores.media.uri, access: "read-write" as const } },
  };
  const hash = sha(Buffer.from("card bytes"));
  const resolveTarget = () => resolveStore(settings, stateDir, t.root, { adapters: [changing] });
  await assert.rejects(pushToStore(resolveTarget, [{ abs, sha256: hash }]), (e: unknown) => {
    assert.equal((e as { code?: string }).code, "storage_checksum");
    return true;
  });
  const { store } = await resolveTarget().open();
  assert.equal(await store.has(hash), false);
  assert.equal(await store.has(sha(Buffer.from("other bytes"))), false);
});
