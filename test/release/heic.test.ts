import "../fixtures/command-directory.ts";
/**
 * HEIC and HEIF reference images. The fixtures are synthetic: a 64x48 image of four flat
 * quadrants (red, green / blue, white), HEVC-coded by x265 4.3 through libheif 1.23.7 with
 * pillow-heif 1.9.0 (`image.save(path, format="HEIF", quality=90, exif=<orientation>)`). libheif
 * writes the orientation as the file's `irot` and `imir` boxes and keeps the EXIF tag, as a phone
 * does. `rotated.heic` is orientation 6, a portrait phone photo, shown a quarter turn clockwise;
 * `mirrored.heic` is orientation 5, mirrored and turned.
 *
 * Photo metadata and EXIF orientation. These fixtures are made here, never from a real
 * photo: the same quadrants, 64x48, encoded by jpeg-js, pngjs and core's WebP encoder. exiftool
 * then writes a made-up position in the South Pacific (48.875 S, 123.375 W), a made-up device,
 * date, creator and IPTC city, and an orientation. `portrait.jpg` is the shape a phone's portrait
 * photo arrives in: stored on its side with orientation 6, and an ICC profile segment (a made-up
 * profile body).
 */
import { inProject } from "../fixtures/request-change.ts";
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ExifTool } from "exiftool-vendored";
import jpeg from "jpeg-js";
import { decodeAs, READ_IMAGE_TYPES } from "../../src/image/decode.ts";
import { decodeHeif } from "../../src/image/heif-decode.ts";
import { createRaster, decodeImage, encodePng, getPixel } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { encodeWebpLossless } from "../../src/image/webp.ts";
import {
  DIGITAL_SOURCE_TYPES,
  embedDigitalSourceType,
  readDigitalSourceType,
} from "../../src/metadata.ts";
import { loadReference, sha256, sniffMediaType } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { sampleProfile, tempProject } from "../../src/testing/index.ts";
import { loadPhotos } from "../../src/turnaround.ts";
import { approve, approveProfile } from "../fixtures/env.ts";
import { bareGitTarget, git, gitTarget } from "../fixtures/git.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";
import { withYes } from "../fixtures/yes.ts";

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

const exiftool = new ExifTool({ maxProcs: 1 });
after(() => exiftool.end());
const made = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-photo-")));
/** The tags exiftool reads that say where, when, by whom or on what an image was made. */
const CARRIED = /^(GPS|IFD\d|ExifIFD|IPTC|Photoshop|XMP-(?!iptcExt))|:(Comment|Make|Model)$/;
async function carried(bytes: Uint8Array, mediaType: string): Promise<string[]> {
  const file = join(await mkdtemp(join(made, "read-")), `image.${mediaType.split("/")[1]}`);
  await writeFile(file, bytes);
  return Object.keys(await exiftool.readRaw(file, ["-G1", "-a", "-s"])).filter((tag) =>
    CARRIED.test(tag),
  );
}
/** A JPEG `APP2` segment holding an ICC profile: here a made-up body, in one part of one. */
const PROFILE = Buffer.from("ICC_PROFILE\0\x01\x01made-up profile", "latin1");
const ICC = Buffer.concat([Buffer.from([0xff, 0xe2, 0, PROFILE.length + 2]), PROFILE]);
/** The fixture `name`: the quadrants in its extension's format, with the metadata and `orientation`. */
async function photo(name: string, orientation: number): Promise<string> {
  const image = createRaster(64, 48);
  const colours = [RED, GREEN, BLUE, WHITE].map((c) => [
    ...(c as string).split(",").map(Number),
    255,
  ]);
  for (let y = 0; y < 48; y++)
    for (let x = 0; x < 64; x++)
      image.data.set(colours[(y < 24 ? 0 : 2) + (x < 32 ? 0 : 1)]!, (y * 64 + x) * 4);
  const coded = jpeg.encode({ ...image, data: Buffer.from(image.data) }, 92).data;
  const bytes = {
    jpg: Buffer.concat([coded.subarray(0, 20), ICC, coded.subarray(20)]),
    png: encodePng(image),
    webp: encodeWebpLossless(image),
  }[name.split(".")[1] as "jpg" | "png" | "webp"];
  const path = join(made, name);
  await writeFile(path, bytes);
  const position = {
    GPSLatitude: 48.875,
    GPSLatitudeRef: "S",
    GPSLongitude: 123.375,
    GPSLongitudeRef: "W",
  };
  const device = { Make: "Synthetic", Model: "Fixture 1", DateTimeOriginal: "2000:01:01 00:00:00" };
  const words = {
    "XMP-dc:Creator": "nobody",
    ...(name.endsWith(".jpg") && { "IPTC:City": "Nowhere", Comment: "made up" }),
  };
  await exiftool.write(
    path,
    { ...position, ...device, ...words, "Orientation#": orientation } as never,
    ["-overwrite_original"],
  );
  return path;
}
const PORTRAIT = await photo("portrait.jpg", 6);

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
  const image = `${ROTATED}#xywh=24,0,24,32`;
  const added = await withYes(() => cli([...add, "--image", image, "--json"]));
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
    const origin = { kind: "human-made", evidence: "I took the photo." };
    await writeFile(at("origin.json"), JSON.stringify(origin));
    const stage = [
      "stage-source",
      "--digital-source-type",
      "digitalCapture",
      "--origin",
      at("origin.json"),
      "--source",
      ROTATED,
      "--spec",
      at("photo.json"),
      "--json",
    ];
    const r = await inProject(project.dir, () =>
      cli([...stage, "--profile", at("profile.json"), "--runs", at("runs")]),
    );
    const record = JSON.parse(r.stdout);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const source = await bytesOf(ROTATED);
    assert.deepEqual(record.sourceFile, {
      name: "rotated.heic",
      sha256: sha256(source),
      mediaType: "image/heic",
    });
    const staged = decodeImage(await bytesOf(join(record.runDir, "c1.png")));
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

test("turnaround crops, shows and sends a photo with an orientation tag as displayed, without its metadata; the record names the file", async () => {
  const { turnaround } = await world();
  const region = "xywh=0,0,24,32";
  const photos = [PORTRAIT, `${PORTRAIT}#${region}`];
  const file = await bytesOf(PORTRAIT);
  assert.ok((await carried(file, "image/jpeg")).some((tag) => tag.startsWith("GPS:")));
  const r = await turnaround(photos, "--candidates", "1", "--provider-script", SCRIPT);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r.stdout);
  const named = { sha256: sha256(file), mediaType: "image/jpeg" };
  assert.deepEqual(doc(await readFile(join(run["runDir"], "turnaround.json"), "utf8"))["photos"], [
    { label: "photo 1", ...named },
    { label: "photo 2", ...named, region },
  ]);

  const sent = await loadPhotos(photos);
  assert.deepEqual(
    run["candidates"][0].calls[0].referenceHashes,
    sent.map((p) => p.sha256),
  );
  assert.deepEqual(
    sent.map((p) => p.mediaType),
    ["image/jpeg", "image/png"],
  );
  for (const p of sent) assert.deepEqual(await carried(p.bytes, p.mediaType), [], p.path);
  assert.ok(Buffer.from(sent[0]!.bytes).includes(ICC), "the colour profile is carried over");
  const [whole, cropped] = sent.map((p) => decodeImage(p.bytes)) as [Raster, Raster];
  assert.deepEqual([whole.width, whole.height, cropped.width, cropped.height], [48, 64, 24, 32]);
  assert.deepEqual(quadrants(whole), ROTATED_SHOWN);
  assert.deepEqual(quadrants(cropped), [BLUE, BLUE, BLUE, BLUE]);

  // On the contact sheet red is above green, as displayed; as stored it is beside it.
  const contact = decodeImage(await bytesOf(join(run["runDir"], "contact.png")));
  const centre = (channel: number) => {
    let [x, y, n] = [0, 0, 0];
    for (let i = 0; i < contact.data.length; i += 4) {
      const [low, high] = [contact.data[i + 1 - channel]!, contact.data[i + channel]!];
      if (high < 200 || low > 60 || contact.data[i + 2]! > 60) continue;
      x += (i / 4) % contact.width;
      y += Math.floor(i / 4 / contact.width);
      n++;
    }
    return { x: x / n, y: y / n };
  };
  const [red, green] = [centre(0), centre(1)];
  assert.ok(green.y - red.y > Math.abs(green.x - red.x) + 1, JSON.stringify({ red, green }));
});

test("a reference of each type is loaded without its metadata, its pixels and mark kept; one that carries none is the file", async () => {
  for (const name of ["plain.jpg", "plain.png", "plain.webp"]) {
    const path = await photo(name, 1);
    const file = await bytesOf(path);
    const type = sniffMediaType(file);
    assert.ok((await carried(file, type)).length > 0, name);
    const sent = await loadReference(path, "perspective", ".");
    assert.deepEqual(await carried(sent.bytes, sent.mediaType), [], name);
    assert.deepEqual(sent.region, { sha256: sha256(file), mediaType: type }, name);
    // The coded pixels are the file's own: nothing was compressed again.
    assert.deepEqual(await decodeAs(sent.bytes, type, name), await decodeAs(file, type, name));
    assert.equal(Buffer.from(sent.bytes).includes(ICC), name.endsWith(".jpg"), name);

    // What was sent carries nothing more to remove, so it is loaded as the file it is.
    await writeFile(path, sent.bytes);
    const again = await loadReference(path, "perspective", ".");
    assert.deepEqual([again.sha256, again.region], [sha256(sent.bytes), undefined], name);
    // A mark Assetgrove wrote stays; one inside a camera's packet is written back alone.
    const marked = embedDigitalSourceType(sent.bytes, type, DIGITAL_SOURCE_TYPES.generated);
    await writeFile(path, marked);
    assert.equal((await loadReference(path, "perspective", ".")).sha256, sha256(marked), name);
    await writeFile(path, embedDigitalSourceType(file, type, DIGITAL_SOURCE_TYPES.generated));
    const kept = await loadReference(path, "perspective", ".");
    assert.deepEqual(await carried(kept.bytes, type), [], name);
    assert.equal(kept.region?.digitalSourceType, DIGITAL_SOURCE_TYPES.generated, name);
    assert.equal(readDigitalSourceType(kept.bytes, type), DIGITAL_SOURCE_TYPES.generated, name);
  }
  // A PNG and a WebP with an orientation tag, and a HEIC, are sent decoded as displayed.
  for (const [path, shown] of [
    [await photo("turned.png", 6), ROTATED_SHOWN],
    [await photo("turned.webp", 8), [GREEN, WHITE, RED, BLUE]],
    [ROTATED, ROTATED_SHOWN],
  ] as const) {
    const file = await bytesOf(path);
    assert.ok((await carried(file, sniffMediaType(file))).length > 0, path);
    const sent = await loadReference(path, "perspective", ".");
    assert.equal(sent.mediaType, "image/jpeg", path);
    assert.deepEqual(await carried(sent.bytes, sent.mediaType), [], path);
    assert.deepEqual(quadrants(decodeImage(sent.bytes)), shown, path);
  }
});

test("look sample and bible anchor add read a photo with an orientation tag as displayed; the anchor kept, listed and sent has no metadata, also for a photo inside the bible folder", async () => {
  const { w, bible } = await world();
  const sampled = await cli(["look", "sample", "--image", PORTRAIT, "--segment", "none", "--json"]);
  assert.equal(sampled.code, 0, sampled.stdout + sampled.stderr);
  const measured = doc(sampled.stdout)["measured"];
  assert.deepEqual([measured.width, measured.height], [48, 64]);

  const add = ["bible", "anchor", "add", "--bible", bible, "--role", "positive", "--json"];
  // A photo inside the bible folder is not listed in place: the bible lists a copy without its metadata.
  const inside = join(w.bibleDir, "inside.jpg");
  await copyFile(PORTRAIT, inside);
  for (const [image, region, shown] of [
    [PORTRAIT, null, ROTATED_SHOWN],
    [`${PORTRAIT}#xywh=24,0,24,32`, { x: 24, y: 0, w: 24, h: 32 }, [RED, RED, RED, RED]],
    [inside, null, ROTATED_SHOWN],
  ] as const) {
    const added = await withYes(() => cli([...add, "--image", image]));
    assert.equal(added.code, 0, added.stdout + added.stderr);
    const anchor = doc(added.stdout);
    assert.deepEqual(anchor["region"], region);
    assert.match(anchor["anchor"].path, /^anchors\//);
    const stored = await bytesOf(join(w.bibleDir, anchor["anchor"].path));
    assert.deepEqual(await carried(stored, anchor["mediaType"]), []);
    assert.deepEqual(quadrants(decodeImage(stored)), shown);
    // What a later call sends of the anchor the bible lists is that file, as it is.
    const sent = await loadReference(anchor["anchor"].path, "anchor", w.bibleDir);
    assert.deepEqual([sent.bytes, sent.region], [stored, undefined]);
  }
  const listed = (await readFile(bible, "utf8")).match(
    /anchors\/inside-[0-9a-f]{12}\.jpg|inside\.jpg/g,
  );
  assert.deepEqual(listed?.length, 1, "the bible lists the copy, not the photo given");
  assert.match(listed![0]!, /^anchors\//);
});

test("turnaround reads photos committed to the repository from a checkout, as any photo; one left as a Git LFS pointer exits 2 before anything is spent", async () => {
  const { runs, turnaround } = await world();
  // The repository a person uploaded the photos to from GitHub, and a checkout of it.
  const upstream = bareGitTarget(realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-upload-"))));
  const folder = join(".assetgrove", "photos", "fern");
  await mkdir(join(upstream, folder), { recursive: true });
  await copyFile(ROTATED, join(upstream, folder, "side.heic"));
  await copyFile(PORTRAIT, join(upstream, folder, "front.jpg"));
  // A photo the host keeps in LFS reaches a checkout without git-lfs as its pointer file.
  const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${"0".repeat(64)}\nsize 1234\n`;
  await writeFile(join(upstream, folder, "back.jpg"), pointer);
  git(upstream, ["add", "."]);
  git(upstream, ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "photos"]);
  const checkout = join(
    realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-checkout-"))),
    "game",
  );
  git(tmpdir(), ["clone", "-q", upstream, checkout]);
  const at = (name: string) => join(checkout, folder, name);

  const photos = [at("side.heic"), at("front.jpg")];
  const r = await turnaround(photos, "--candidates", "1", "--provider-script", SCRIPT);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r.stdout);
  const record = doc(await readFile(join(run["runDir"], "turnaround.json"), "utf8"));
  assert.deepEqual(record["photos"], [
    { label: "photo 1", sha256: sha256(await bytesOf(ROTATED)), mediaType: "image/heic" },
    { label: "photo 2", sha256: sha256(await bytesOf(PORTRAIT)), mediaType: "image/jpeg" },
  ]);
  const sent = await loadPhotos(photos);
  assert.deepEqual(
    run["candidates"][0].calls[0].referenceHashes,
    sent.map((p) => p.sha256),
  );
  for (const p of sent) assert.deepEqual(await carried(p.bytes, p.mediaType), [], p.path);

  const before = await readdir(runs);
  for (const check of [[], ["--check-photos"]]) {
    const refused = await turnaround([at("back.jpg")], ...check, "--provider-script", SCRIPT);
    assert.equal(refused.code, 2, refused.stdout + refused.stderr);
    const error = doc(refused.stdout)["error"];
    assert.equal(error.code, "invalid_input");
    assert.ok(error.message.includes(at("back.jpg")), error.message);
    assert.ok(error.message.includes("git lfs pull"), error.message);
  }
  assert.deepEqual(await readdir(runs), before);
});
