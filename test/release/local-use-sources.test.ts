/** The commands that send an image refuse exactly the local ones they would send. */
import { approve, stateDir } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { crc32 } from "node:zlib";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BIBLE_PRESETS, serializeBible } from "../../src/bible.ts";
import type { ArtBible } from "../../src/bible.ts";
import { BIBLE_PATH } from "../../src/init.ts";
import { markProjectBible } from "../../src/local-marks.ts";
import { localLeftOut, withLocalScope } from "../../src/local-use.ts";
import { createLibraryReader } from "../../src/search/reader.ts";
import { fixtureLibrary } from "../fixtures/library.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

const SCRIPT = fileURLToPath(new URL("../fixtures/identity-script.ts", import.meta.url));
approve(SCRIPT);

const sha = async (path: string) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

async function importFlags(root: string, sheet: string): Promise<string[]> {
  await writeFile(join(root, "sheet.png"), syntheticSheet().png);
  await writeFile(join(root, "profile.json"), JSON.stringify(syntheticProfile()));
  return [
    ...["import", "--sheet", sheet, "--profile", join(root, "profile.json")],
    ...["--asset", "fern", "--tool", "hand drawn", "--imports", join(root, "imports")],
    ...["--provider-script", SCRIPT, "--json"],
  ];
}

async function lockBible(root: string, local: string): Promise<string> {
  const ref = createRaster(24, 24);
  setPixel(ref, 3, 3, [180, 90, 40, 255]);
  await mkdir(join(root, "art"), { recursive: true });
  const data = structuredClone(BIBLE_PRESETS["cozy-storybook"]!);
  data.referenceLicense = "NOASSERTION";
  data.world = "Synthetic";
  data.identities = {};
  for (const name of ["fern", "bram"]) {
    await writeFile(join(root, `art/${name}-turnaround.png`), encodePng(ref));
    data.identities[name] = {
      version: `${name}-3`,
      approved: true,
      ...(name === local && { use: "local" as const }),
      turnaround: `${name}-turnaround.png`,
      signatureFeatures: ["striped tail"],
      proportions: "round body",
      palette: ["#b45a28"],
    };
  }
  const bible = join(root, "art/BIBLE.md");
  await writeFile(bible, serializeBible(data, "# Synthetic\n\n## Do's and Don'ts\nDo.\n"));
  return bible;
}

test("import refuses a --sheet marked local when a call would send it, before any run is opened", async () => {
  const root = await mkdtemp(join(tmpdir(), "local-sources-"));
  const flags = await importFlags(root, `${join(root, "sheet.png")}#use=local`);
  const out = await cli([...flags, "--dry-run"]);
  assert.equal(out.code, 2, out.stdout + out.stderr);
  const doc = JSON.parse(out.stdout);
  assert.equal(doc.error.code, "invalid_input");
  const [image] = doc.error.localImages;
  assert.equal(image.path, join(root, "sheet.png"));
  assert.equal(image.sha256, await sha(join(root, "sheet.png")));
  assert.deepEqual(image.from, { suffix: "#use=local", option: "--sheet" });
  assert.equal(image.command, "import");
  assert.match(image.route, /:vision:/);
});

test("identity-check refuses a lock marked local, naming the lock", async () => {
  const bible = await lockBible(await mkdtemp(join(tmpdir(), "local-sources-")), "bram");
  const flags = ["identity-check", "--bible", bible, "--provider-script", SCRIPT, "--json"];
  const out = await cli([...flags, "--dry-run"]);
  assert.equal(out.code, 2, out.stdout + out.stderr);
  const [image] = JSON.parse(out.stdout).error.localImages;
  assert.equal(image.path, "bram-turnaround.png");
  assert.deepEqual(image.from, { bible, entry: "identities.bram" });
  assert.equal(image.command, "identity-check");
  assert.match(image.route, /identity-check/);
});

test("import sends only its own subject's lock, so another subject's local lock is not refused", async () => {
  const root = await mkdtemp(join(tmpdir(), "local-sources-"));
  const bible = await lockBible(root, "bram");
  const flags = await importFlags(root, join(root, "sheet.png"));
  const out = await cli([...flags, "--lock-bible", bible, "--dry-run"]);
  assert.equal(out.code, 0, out.stdout + out.stderr);
});

async function projectBible(root: string, edit: (data: ArtBible) => void): Promise<string> {
  const data = structuredClone(BIBLE_PRESETS["cozy-storybook"]!);
  data.referenceLicense = "NOASSERTION";
  data.world = "Synthetic";
  edit(data);
  const bible = join(root, BIBLE_PATH);
  await mkdir(dirname(bible), { recursive: true });
  await writeFile(bible, serializeBible(data, "# Synthetic\n\n## Do's and Don'ts\nDo.\n"));
  return bible;
}

test("a command not given the project's bible still refuses an image that bible marks local", async () => {
  const root = await mkdtemp(join(tmpdir(), "local-sources-"));
  const flags = await importFlags(root, join(root, "sheet.png"));
  const bible = await projectBible(root, (data) => {
    data.anchors.positive = [{ path: "../../sheet.png", role: "sheet", use: "local" }];
  });
  // A region or mask suffix on the value does not hide the file's mark.
  for (const suffix of ["", "#xywh=percent:0,0,100,100"]) {
    const sheet = flags.indexOf("--sheet") + 1;
    flags[sheet] = `${join(root, "sheet.png")}${suffix}`;
    const out = await cli([...flags, "--dry-run"], { cwd: root });
    assert.equal(out.code, 2, out.stdout + out.stderr);
    const [image] = JSON.parse(out.stdout).error.localImages;
    assert.equal(image.path, "../../sheet.png");
    assert.deepEqual(image.from, { bible: realpathSync(bible), entry: "anchors.positive[0]" });
    assert.equal(image.command, "import");
  }
});

test("card describe refuses an asset whose media a style reference marks local", async () => {
  const lib = fixtureLibrary();
  const script = fileURLToPath(new URL("../fixtures/describe-script.ts", import.meta.url));
  approve(script);
  const bible = await projectBible(lib.dir, (data) => {
    data.styleReferences = [{ asset: "rock", rights: "own", use: "local" }];
  });
  const out = await cli([
    ...["card", "describe", join(lib.root, "rock.md"), "--target", lib.dir],
    ...["--provider-script", script, "--json", "--dry-run"],
  ]);
  assert.equal(out.code, 2, out.stdout + out.stderr);
  const [image] = JSON.parse(out.stdout).error.localImages;
  assert.deepEqual(image.from, { bible, entry: "styleReferences[0]" });
  assert.equal(image.command, "card describe");
  assert.match(image.route, /:vision:/);
});

test("a hosted search leaves out every image the project's bible marks local, and lists each", async () => {
  const lib = fixtureLibrary();
  await writeFile(join(lib.dir, "anchor.png"), encodePng(createRaster(4, 4)));
  const bible = await projectBible(lib.dir, (data) => {
    data.anchors.positive = [{ path: "../../anchor.png", role: "mood", use: "local" }];
    // A library asset marked local through its style-reference entry is marked by its file too.
    data.styleReferences = [{ asset: "lantern", rights: "own", use: "local" }];
  });
  const settings = { folders: [], candidates: false };
  await withLocalScope("search index", async () => {
    await markProjectBible(lib.dir);
    const all = await (await createLibraryReader({ dir: lib.dir, stateDir, settings })).list();
    assert.ok(all.some((i) => i.id === "lantern") && all.some((i) => i.path === "anchor.png"));
    const reader = await createLibraryReader({
      dir: lib.dir,
      stateDir,
      settings,
      sendsTo: "p:embed:m",
    });
    const sent = await reader.list();
    assert.ok(!sent.some((i) => i.id === "lantern" || i.path === "anchor.png"));
    const left = localLeftOut();
    assert.deepEqual(
      left.map((i) => i.from).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      [
        { bible, entry: "anchors.positive[0]" },
        { bible, entry: "styleReferences[0]" },
      ],
    );
    assert.ok(left.every((i) => i.route === "p:embed:m" && i.sha256.length === 64));
  });
});

test("a server that embeds receives no image marked local, and each pick's view without its metadata", async () => {
  const lib = fixtureLibrary();
  await writeFile(join(lib.dir, "anchor.png"), encodePng(createRaster(4, 4)));
  await projectBible(lib.dir, (data) => {
    data.anchors.positive = [{ path: "../../anchor.png", role: "mood", use: "local" }];
    data.styleReferences = [{ asset: "lantern", rights: "own", use: "local" }];
  });
  const settings = { folders: [], candidates: false };
  await withLocalScope("search index", async () => {
    await markProjectBible(lib.dir);
    const reader = await createLibraryReader({
      dir: lib.dir,
      stateDir,
      settings,
      serverSendsTo: "https://idx.example.com",
    });
    const sent = await reader.list();
    assert.ok(!sent.some((i) => i.id === "lantern" || i.path === "anchor.png"));
    const left = localLeftOut();
    assert.equal(left.length, 2);
    assert.ok(left.every((i) => i.route === "https://idx.example.com"));

    // A pick whose file carries a text chunk: the file keeps it, the view the server gets does not.
    const fern = sent.find((i) => i.id === "fern");
    assert.ok(fern);
    const png = Buffer.from(encodePng(createRaster(4, 4)));
    const data = Buffer.from("Comment\0GPSLatitude 51.5 SerialNumber SN-1234");
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write("tEXt", 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    const tagged = Buffer.concat([png.subarray(0, 33), head, data, crc, png.subarray(33)]);
    await writeFile(join(lib.dir, fern.path), tagged);
    const loaded = await reader.load(fern);
    assert.deepEqual(Buffer.from(loaded.bytes), tagged, "the file's own bytes name it");
    const view = Buffer.from(loaded.views[0]?.image ?? []);
    assert.ok(view.length > 0);
    assert.ok(!view.includes("GPSLatitude") && !view.includes("SN-1234"));
    const plain = await createLibraryReader({ dir: lib.dir, stateDir, settings });
    const own = (await plain.list()).find((i) => i.id === "fern");
    assert.deepEqual(Buffer.from((await plain.load(own!)).views[0]?.image ?? []), tagged);
  });
});
