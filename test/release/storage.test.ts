import { stateDir, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { planDelivery } from "../../src/delivery.ts";
import { PROFILE_PATH } from "../../src/init.ts";
import { parseCard } from "../../src/library/card.ts";
import { readLibrary } from "../../src/library/maintain.ts";
import { createLibraryReader } from "../../src/search/reader.ts";
import { importSheet, writeFamilies } from "../../src/sheet/import.ts";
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
