/**
 * HEIC and HEIF reference images (#1068). The fixtures are synthetic: a 64x48 image of four flat
 * quadrants (red, green / blue, white), HEVC-coded by x265 4.3 through libheif 1.23.7 with
 * pillow-heif 1.9.0 (`image.save(path, format="HEIF", quality=90, exif=<orientation>)`). libheif
 * writes the orientation as the file's `irot` and `imir` boxes and keeps the EXIF tag, as a phone
 * does. `rotated.heic` is orientation 6, a portrait phone photo, shown a quarter turn clockwise;
 * `mirrored.heic` is orientation 5, mirrored and turned.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { READ_IMAGE_TYPES } from "../../src/image/decode.ts";
import { decodeHeif } from "../../src/image/heif-decode.ts";
import { decodeImage, getPixel } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { loadReference, sha256, sniffMediaType } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { sampleProfile, tempProject } from "../../src/testing/index.ts";
import { loadPhotos } from "../../src/turnaround.ts";
import { approve, approveProfile } from "../fixtures/env.ts";
import { gitTarget } from "../fixtures/git.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const fixture = (name: string) =>
  fileURLToPath(new URL(`../fixtures/heic/${name}`, import.meta.url));
const ROTATED = fixture("rotated.heic");
const SCRIPT = fileURLToPath(new URL("../fixtures/turnaround-script.ts", import.meta.url));
approve(SCRIPT);

const [RED, GREEN, BLUE, WHITE] = ["255,0,0", "0,255,0", "0,0,255", "255,255,255"];
/** `rotated.heic` as displayed, 48x64: its quadrants' colours in reading order. */
const ROTATED_SHOWN = [BLUE, RED, WHITE, GREEN];
// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
const doc = (stdout: string): Record<string, any> => JSON.parse(stdout);
const bytesOf = async (path: string) => new Uint8Array(await readFile(path));

/** The colour at the centre of each quadrant, in reading order, each channel as 0 or 255. */
function quadrants(image: Raster): string[] {
  return [0.25, 0.75].flatMap((fy) =>
    [0.25, 0.75].map((fx) =>
      getPixel(image, Math.floor(image.width * fx), Math.floor(image.height * fy))
        .slice(0, 3)
        .map((channel) => (channel > 127 ? 255 : 0))
        .join(","),
    ),
  );
}

async function world() {
  const w = await syntheticWorld();
  const dir = realpathSync(w.dir);
  gitTarget(dir);
  const bible = await syntheticBibleMd(w);
  const profile = join(dir, "profile.json");
  await writeFile(profile, JSON.stringify(w.profile));
  approveProfile(w.profile, { targetDir: dir });
  const runs = join(dir, "runs");
  /** A turnaround of fern from `photos`, printed as JSON. */
  const turnaround = (photos: string[], ...more: string[]) =>
    cli(
      ["turnaround", "--subject", "fern", "--bible", bible, "--profile", profile, "--runs", runs]
        .concat(photos.flatMap((photo) => ["--photo", photo]))
        .concat(more, "--json"),
    );
  return { w, bible, runs, turnaround };
}

test("a HEIC decodes as displayed: its rotation, mirror and crop are applied", async () => {
  for (const [name, shown] of [
    ["rotated.heic", ROTATED_SHOWN],
    ["mirrored.heic", [RED, BLUE, GREEN, WHITE]],
  ] as const) {
    const bytes = await bytesOf(fixture(name));
    assert.equal(sniffMediaType(bytes), "image/heic");
    const image = await decodeHeif(bytes);
    assert.deepEqual([image.width, image.height], [48, 64], name);
    assert.deepEqual(quadrants(image), shown, name);
  }
});

test("turnaround takes HEIC photos: the dry run and the record name the files, the provider gets them as displayed, a region is cropped", async () => {
  const { runs, turnaround } = await world();
  const region = "xywh=0,0,24,32";
  const photos = [ROTATED, `${ROTATED}#${region}`];
  const file = sha256(await bytesOf(ROTATED));
  const named = [
    { label: "photo 1", sha256: file, mediaType: "image/heic" },
    { label: "photo 2", sha256: file, mediaType: "image/heic", region },
  ];
  const dry = await turnaround(photos, "--dry-run");
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  assert.deepEqual(doc(dry.stdout)["plan"].photos, named);
  assert.equal(existsSync(runs), false);

  const r = await turnaround(photos, "--candidates", "1", "--provider-script", SCRIPT);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r.stdout);
  const record = doc(await readFile(join(run["runDir"], "turnaround.json"), "utf8"));
  assert.deepEqual(record["photos"], named);

  // What the call sent: the whole photo as a JPEG and the region as a PNG, both as displayed.
  const sent = await loadPhotos(photos);
  assert.deepEqual(
    run["candidates"][0].calls[0].referenceHashes,
    sent.map((p) => p.sha256),
  );
  assert.deepEqual(
    sent.map((p) => p.mediaType),
    ["image/jpeg", "image/png"],
  );
  const [whole, cropped] = sent.map((p) => decodeImage(p.bytes)) as [Raster, Raster];
  assert.deepEqual([whole.width, whole.height, cropped.width, cropped.height], [48, 64, 24, 32]);
  assert.deepEqual(quadrants(whole), ROTATED_SHOWN);
  assert.deepEqual(quadrants(cropped), [BLUE, BLUE, BLUE, BLUE]);

  // The contact sheet shows the photos: the scripted sheets are grey, so only a photo is blue.
  const contact = decodeImage(await bytesOf(join(run["runDir"], "contact.png")));
  let blue = 0;
  for (let i = 0; i < contact.data.length; i += 4)
    if (contact.data[i + 2]! > 200 && contact.data[i]! < 60 && contact.data[i + 1]! < 60) blue++;
  assert.ok(blue > 0);
});

test("look sample, look segment and bible anchor add read a HEIC as displayed", async () => {
  const { w, bible } = await world();
  const file = sha256(await bytesOf(ROTATED));
  const sampled = await cli(["look", "sample", "--image", ROTATED, "--segment", "none", "--json"]);
  assert.equal(sampled.code, 0, sampled.stdout + sampled.stderr);
  const measured = doc(sampled.stdout)["measured"];
  assert.deepEqual([measured.sha256, measured.width, measured.height], [file, 48, 64]);

  const out = join(realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-heic-"))), "mask.png");
  const segmented = await cli(["look", "segment", "--image", ROTATED, "--out", out, "--json"]);
  assert.equal(segmented.code, 0, segmented.stdout + segmented.stderr);
  const mask = decodeImage(await bytesOf(out));
  assert.deepEqual([mask.width, mask.height], [48, 64]);

  const add = ["bible", "anchor", "add", "--bible", bible, "--role", "positive"];
  const added = await cli([...add, "--image", `${ROTATED}#xywh=24,0,24,32`, "--json"]);
  assert.equal(added.code, 0, added.stdout + added.stderr);
  const anchor = doc(added.stdout);
  assert.deepEqual(anchor["region"], { x: 24, y: 0, w: 24, h: 32 });
  const stored = decodeImage(await bytesOf(join(w.bibleDir, anchor["anchor"].path)));
  assert.deepEqual(quadrants(stored), [RED, RED, RED, RED]);
});

test("a HEIC a bible or spec names is loaded as the JPEG sent, with the file's hash and type kept", async () => {
  const reference = await loadReference(ROTATED, "perspective", ".");
  assert.equal(reference.mediaType, "image/jpeg");
  assert.equal(reference.sha256, sha256(reference.bytes));
  assert.deepEqual(quadrants(decodeImage(reference.bytes)), ROTATED_SHOWN);
  assert.deepEqual(reference.region, {
    sha256: sha256(await bytesOf(ROTATED)),
    mediaType: "image/heic",
  });
});

test("stage-source stages a HEIC still's decoded pixels unchanged and records the file", async () => {
  const project = tempProject();
  try {
    project.writeSettings({ providers: {} });
    const at = (name: string) => join(project.dir, name);
    await writeFile(at("profile.json"), JSON.stringify(sampleProfile({ validator: undefined })));
    const spec = { kind: "still", assetId: "photo", frames: { width: 48, height: 64 } };
    await writeFile(at("photo.json"), JSON.stringify(spec));
    const stage = ["stage-source", "--source", ROTATED, "--spec", at("photo.json"), "--json"];
    const r = await project.cli([...stage, "--profile", at("profile.json"), "--runs", at("runs")]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const source = await bytesOf(ROTATED);
    assert.deepEqual(r.json?.["sourceFile"], {
      name: "rotated.heic",
      sha256: sha256(source),
      mediaType: "image/heic",
    });
    const staged = decodeImage(await bytesOf(join(r.json?.["runDir"] as string, "c1.png")));
    assert.deepEqual(staged, await decodeHeif(source));
  } finally {
    project.close();
  }
});

test("a file of a type not read, and a HEIC that does not decode, exit 2 invalid_input before anything is spent", async () => {
  const { runs, turnaround } = await world();
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-heic-")));
  const broken = join(dir, "broken.heic");
  await writeFile(broken, (await bytesOf(ROTATED)).subarray(0, 400));
  const unread = join(dir, "notes.heic");
  await writeFile(unread, "not an image");
  for (const photo of [broken, unread, `${unread}#xywh=0,0,4,4`]) {
    const r = await turnaround([photo], "--provider-script", SCRIPT);
    assert.equal(r.code, 2, r.stdout + r.stderr);
    const error = doc(r.stdout)["error"];
    assert.equal(error.code, "invalid_input");
    if (photo !== broken)
      for (const type of READ_IMAGE_TYPES) assert.ok(error.message.includes(type), error.message);
    assert.equal(existsSync(runs), false);
  }
});
