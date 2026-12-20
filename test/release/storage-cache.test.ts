import { stateDir, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { chmod, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { PROFILE_PATH } from "../../src/init.ts";
import { importSheet, writeFamilies } from "../../src/sheet/import.ts";
import { cli } from "../../src/testing/cli.ts";
import { git, gitTarget } from "../fixtures/git.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";

const MEDIA = "assets/fern-idle.png";
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const cacheObject = (hex: string) => join(stateDir, "storage", "cache", "sha256", hex);

type Run = Record<string, unknown> & { error?: { code: string } };
interface FileRow {
  state: string;
  cached: boolean;
  pinned: boolean;
  remote?: string;
  sha256: string;
}

/** A Git target with a synthetic third-party sheet imported and handed off under terms giving `redistribution`. */
async function target(redistribution: "yes" | "no", card?: string) {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-cache-")));
  gitTarget(root);
  const profile = libraryProfile();
  profile.layout.media = "assets/{{spec.assetId}}-{{spec.animationFamily}}.{{output.extension}}";
  profile.layout.manifest = "manifests/{{spec.assetId}}-{{spec.animationFamily}}.json";
  mkdirSync(join(root, ".assetgrove"), { recursive: true });
  await writeFile(join(root, PROFILE_PATH), JSON.stringify(profile));
  const run = async (args: string[]) =>
    JSON.parse((await cli([...args, "--target", root, "--json"])).stdout) as Run;
  if (card !== undefined) {
    mkdirSync(join(root, "assets"));
    await writeFile(join(root, "assets", "fern-idle.md"), card);
    return { root, run };
  }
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
  await writeFamilies({
    importDir,
    targetDir: root,
    grouping: {
      ...grouping,
      status: "confirmed",
      families: [{ name: "idle", frames: [1, 2, 3, 4], reason: "synthetic idle" }],
      unassigned: [],
    },
  });
  return { root, run };
}

/** A private asset and a `file` store for it; the second target is a clone of the first's card. */
async function privateAsset() {
  const t = await target("no");
  const dir = `${t.root}-media-store`;
  const storage = {
    store: { use: "media" },
    stores: { media: { uri: pathToFileURL(dir).href } },
  };
  writeSettings({ storage });
  const bytes = await readFile(join(t.root, MEDIA));
  const hex = sha(bytes);
  return { ...t, dir, storage, bytes, hex, copy: join(dir, "sha256", hex) };
}

const status = async (t: { run: (a: string[]) => Promise<Run> }, ...args: string[]) => {
  const r = await t.run(["storage", "status", ...args]);
  assert.equal(r.error, undefined, JSON.stringify(r));
  const assets = r["assets"] as Array<{ files: FileRow[] }>;
  return { row: assets[0]!.files[0]!, cache: r["cache"] as Record<string, unknown> };
};

/** A public asset whose media is committed to a bare `file://` origin through LFS. */
async function publicAsset() {
  const t = await target("yes");
  const remote = `${t.root}-remote.git`;
  git(t.root, ["init", "-q", "--bare", remote]);
  git(t.root, ["remote", "add", "origin", pathToFileURL(remote).href]);
  git(t.root, ["lfs", "install", "--local"]);
  git(t.root, ["add", "-A"]);
  git(t.root, ["-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qm", "x"]);
  git(t.root, ["push", "-q", "origin", "HEAD"]);
  const bytes = await readFile(join(t.root, MEDIA));
  const hex = sha(bytes);
  const toPointer = async () => {
    const pointer = git(t.root, ["lfs", "pointer", `--file=${MEDIA}`]);
    await writeFile(join(t.root, MEDIA), pointer);
    await rm(join(t.root, ".git", "lfs", "objects"), { recursive: true, force: true });
  };
  return { ...t, remote, bytes, hex, toPointer };
}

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

  const b = await target("no", card);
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

test("deliver fetches a public pointer under storage.fetch on-demand, and under explicit makes no network call and reports the missing object", async () => {
  const p = await publicAsset();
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
      (await cli(["deliver", "--selection", selection, "--out", join(p.root, "..", out), "--json"]))
        .stdout,
    ) as Run;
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
  assert.deepEqual(await readFile(join(p.root, MEDIA)), p.bytes);
});
