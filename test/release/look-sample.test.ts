/**
 * `look sample` (#923) on generated images: roles and a 0.5% accent, white-point recovery of a warm
 * cast, seeded noise, the HSV ranges, swatches, what was measured, determinism, refusals,
 * self-segmentation against `look segment`'s source, and the look through `init --look`.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, decodePng, encodePng, getPixel, setPixel } from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { MERGE_DELTA_E } from "../../src/image/sample.ts";
import { sha256 } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { git } from "../fixtures/git.ts";

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
const doc = (stdout: string): Record<string, any> => JSON.parse(stdout);
/** A printed colour. */
interface Colour {
  name: string;
  role: string;
  hex: string;
  oklch: number[];
  share: number;
  pixels: number;
}
const dir = async () => realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-sample-")));

/** A seeded generator (mulberry32). */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const [W, H] = [200, 200];
const GROUND = [215, 215, 215];
const INK = [40, 36, 48];
const MID = [120, 110, 95];
const RED = [200, 30, 40];
/** A warm cast, multiplied into linear light; it keeps a white's luminance. */
const CAST = [1.3, 0.96, 0.6];

const linear = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const encode = (l: number) =>
  Math.round(255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055));

/** `paint(x, y)`'s colours, with `cast` multiplied in and up to ±`noise` added per channel (seeded). */
function draw(paint: (x: number, y: number) => number[], cast?: number[], noise = 0): Raster {
  const image = createRaster(W, H);
  const next = random(923);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let c = paint(x, y);
      if (cast) c = c.map((v, i) => encode(linear(v) * cast[i]!));
      if (noise)
        c = c.map((v) => Math.min(255, Math.max(0, v + Math.round((next() * 2 - 1) * noise))));
      setPixel(image, x, y, [...c, 255]);
    }
  return image;
}

/** A 10 x 20 red patch: 0.5% of the image. */
const patch = (x: number, y: number) => x >= 100 && x < 110 && y >= 100 && y < 120;
const greyField = (x: number, y: number) => (patch(x, y) ? RED : [128, 128, 128]);
const art = (x: number, y: number) => (patch(x, y) ? RED : y < 20 ? INK : x < 60 ? MID : GROUND);

async function sample(image: Raster | string, ...args: string[]) {
  const file = typeof image === "string" ? image : join(await dir(), "ref.png");
  if (typeof image !== "string") await writeFile(file, encodePng(image));
  const r = await cli(["look", "sample", "--image", file, ...args, "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  return { file, out: doc(r.stdout), stdout: r.stdout };
}

/** ΔE OK of two printed colours, from their OKLCH. */
function deltaE(a: { oklch: number[] }, b: { oklch: number[] }) {
  const lab = ([l, c, h]: number[]) => [
    l!,
    c! * Math.cos((h! * Math.PI) / 180),
    c! * Math.sin((h! * Math.PI) / 180),
  ];
  const [p, q] = [lab(a.oklch), lab(b.oklch)];
  return Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!);
}

const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

test("a 0.5% red patch on a grey field is an accent within 8 of the patch; the look passes init --look and bible describe without an accent warning", async () => {
  const { out } = await sample(draw(greyField), "--segment", "none");
  const names = out.colours.map((c: Colour) => [c.name, c.role]);
  assert.deepEqual(names, [
    ["ground", "ground"],
    ["accent-1", "accent"],
  ]);
  const red = out.colours[1];
  rgb(red.hex).forEach((v, i) => assert.ok(Math.abs(v - RED[i]!) <= 8, red.hex));
  const palette = out.look.tokens.palette;
  assert.deepEqual(palette["accent-1"].$extensions, { assetgrove: { role: "accent" } });
  assert.equal(palette["accent-1"].$value.hex, red.hex);

  const project = await dir();
  git(project, ["init", "-q"]);
  await writeFile(join(project, "look.json"), JSON.stringify(out.look));
  const init = await cli([
    ...["init", "--directory", project, "--profile-preset", "sprite-32"],
    ...["--world", "Synthetic world", "--look", join(project, "look.json"), "--json"],
  ]);
  assert.equal(init.code, 0, init.stdout + init.stderr);
  const bible = join(project, ".assetgrove", "art-direction", "BIBLE.md");
  const described = await cli(["bible", "describe", "--bible", bible, "--json"]);
  assert.equal(described.code, 0, described.stdout + described.stderr);
  const warned = doc(described.stdout)["warnings"].map((w: { field: string }) => w.field);
  assert.ok(!warned.includes("tokens.palette.accent-1"), warned.join(", "));
  assert.deepEqual(doc(described.stdout)["tokens"]["palette"], out.look.tokens.palette);
});

test("auto recovers each colour under a warm cast, and with seeded noise, within the merge difference and with the same roles", async () => {
  const { out: plain } = await sample(draw(art), "--segment", "none", "--white-point", "none");
  const roles = plain.colours.map((c: Colour) => c.name);
  assert.deepEqual(roles, ["ground", "ink", "mid-1", "accent-1"]);
  for (const [label, image] of [
    ["cast", draw(art, CAST)],
    ["noise", draw(art, undefined, 12)],
    ["cast and noise", draw(art, CAST, 12)],
  ] as const) {
    const { out } = await sample(image, "--segment", "none");
    assert.deepEqual(
      out.colours.map((c: Colour) => c.name),
      roles,
      label,
    );
    out.colours.forEach((c: Colour, i: number) =>
      assert.ok(deltaE(c, plain.colours[i]) < MERGE_DELTA_E, `${label} ${c.name} ${c.hex}`),
    );
    assert.equal(out.whitePoint.mode, "auto");
  }
  const { out: cast } = await sample(draw(art, CAST), "--segment", "none", "--white-point", "none");
  assert.equal(cast.colours[0].hex, `#${encodeCast(GROUND)}`, "none keeps the cast");
  assert.ok(
    deltaE(cast.colours[0], plain.colours[0]) > MERGE_DELTA_E,
    "the cast is wider than the tolerance",
  );
  assert.equal(cast.whitePoint.white, null);
  const { out: box } = await sample(
    draw(art, CAST),
    "--segment",
    "none",
    "--white-point",
    "150,150,20,20",
  );
  assert.deepEqual(box.whitePoint.box, { x: 150, y: 150, w: 20, h: 20 });
  assert.equal(box.whitePoint.white, `#${encodeCast(GROUND)}`);
  box.colours.forEach((c: Colour, i: number) =>
    assert.ok(deltaE(c, plain.colours[i]) < MERGE_DELTA_E),
  );
});

const encodeCast = (c: number[]) =>
  c
    .map((v, i) =>
      encode(linear(v) * CAST[i]!)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");

/** The nearest-rank `p` percentile of `values`. */
function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(1, Math.ceil(p * sorted.length)) - 1]!;
}

test("valueRange and saturation are the 2nd and 98th percentiles of the pixels' HSV value and saturation, to two decimals", async () => {
  const image = draw((x, y) => [55 + y, 55 + y - Math.floor(x / 4), 55 + y - Math.floor(x / 8)]);
  const { out } = await sample(image, "--segment", "none", "--white-point", "none");
  const values: number[] = [];
  const saturations: number[] = [];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const [r, g, b] = getPixel(image, x, y).map((v) => v / 255) as [number, number, number];
      const high = Math.max(r, g, b);
      values.push(high);
      saturations.push((high - Math.min(r, g, b)) / high);
    }
  const range = (v: number[]) => ({
    min: { $type: "number", $value: Number(percentile(v, 0.02).toFixed(2)) },
    max: { $type: "number", $value: Number(percentile(v, 0.98).toFixed(2)) },
  });
  assert.deepEqual(out.look.tokens.valueRange, range(values));
  assert.deepEqual(out.look.tokens.saturation, range(saturations));
});

test("measured names the region, mask and pixel count; swatches hold one block per colour grouped by role; output is byte-identical", async () => {
  const d = await dir();
  const file = join(d, "ref.png");
  await writeFile(file, encodePng(draw(art)));
  const mask = createRaster(100, 100);
  for (let p = 0; p < 100 * 50; p++) mask.data.fill(255, p * 4, p * 4 + 4);
  await writeFile(join(d, "m.png"), encodePng(mask));
  const swatches = join(d, "sw.png");
  const args = ["--white-point", "none", "--swatches", swatches];
  const first = await sample(`${file}#xywh=50,0,100,100&mask=${join(d, "m.png")}`, ...args);
  const bytes = await readFile(swatches);
  const again = await sample(`${file}#xywh=50,0,100,100&mask=${join(d, "m.png")}`, ...args);
  assert.equal(again.stdout, first.stdout);
  assert.deepEqual(await readFile(swatches), bytes);
  const { out } = first;
  assert.deepEqual(out.measured, {
    image: file,
    sha256: sha256(new Uint8Array(await readFile(file))),
    width: W,
    height: H,
    region: { x: 50, y: 0, w: 100, h: 100 },
    mask: join(d, "m.png"),
    maskSha256: sha256(new Uint8Array(await readFile(join(d, "m.png")))),
    pixels: 100 * 50,
  });
  assert.equal(out.swatches, swatches);
  assert.equal(out.parts, undefined, "an explicit mask turns segmentation off");
  const capped = await sample(file, "--segment", "none", "--colours", "2");
  assert.equal(capped.out.colours.length, 2);
  // The mask keeps the region's top 50 rows: rows 0-19 ink, then columns 50-59 mid, the rest ground.
  assert.deepEqual(
    out.colours.map((c: Colour) => [c.name, c.pixels]),
    [
      ["ground", 2700],
      ["ink", 2000],
      ["mid-1", 300],
    ],
  );
  assert.ok(out.colours.every((c: Colour) => c.oklch.length === 3 && c.share === c.pixels / 5000));
  const png = decodePng(bytes);
  assert.deepEqual([png.width, png.height], [64 * 3 + 16 * 2, 64]);
  for (const [i, x] of [32, 32 + 64 + 16, 32 + 128 + 32].entries())
    assert.deepEqual(getPixel(png, x, 32), [...rgb(out.colours[i].hex), 255]);
});

test("valueRange and saturation are taken after the white point: a cast image under auto or a box gives the uncast image's ranges", async () => {
  const ranges = (out: ReturnType<typeof doc>) =>
    [out.look.tokens.valueRange, out.look.tokens.saturation].flatMap((r) => [
      r.min.$value as number,
      r.max.$value as number,
    ]);
  const { out: plain } = await sample(draw(art), "--segment", "none", "--white-point", "none");
  const { out: captured } = await sample(
    draw(art, CAST),
    "--segment",
    "none",
    "--white-point",
    "none",
  );
  const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) <= 0.02);
  assert.ok(!near(ranges(captured), ranges(plain)), `none keeps the cast: ${ranges(captured)}`);
  for (const whitePoint of ["auto", "150,150,20,20"]) {
    const { out } = await sample(draw(art, CAST), "--segment", "none", "--white-point", whitePoint);
    assert.ok(
      near(ranges(out), ranges(plain)),
      `${whitePoint}: ${ranges(out)} against ${ranges(plain)}`,
    );
  }
});

test("--swatches naming the image, the mask or a file self-segmentation writes exits 2 invalid_input naming --swatches, and writes nothing", async () => {
  const d = await dir();
  const file = join(d, "ref.png");
  const mask = join(d, "m.png");
  await writeFile(file, encodePng(draw(art)));
  await writeFile(mask, encodePng(draw(() => [255, 255, 255])));
  const before = await readFile(file);
  const cases: string[][] = [
    ["--image", file, "--segment", "none", "--swatches", file],
    ["--image", `${file}#mask=${mask}`, "--swatches", mask],
    ["--image", file, "--swatches", join(d, "ref.mask.png")],
    ["--image", file, "--swatches", join(d, "ref.mask.art.png")],
    ["--image", file, "--swatches", join(d, "ref.preview.png")],
  ];
  for (const args of cases) {
    const r = await cli(["look", "sample", ...args, "--json"]);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    const error = doc(r.stdout)["error"];
    assert.equal(error.code, "invalid_input");
    assert.ok(error.message.includes("--swatches"), error.message);
  }
  assert.deepEqual(await readFile(file), before);
  assert.ok(!existsSync(join(d, "ref.preview.png")) && !existsSync(join(d, "ref.mask.png")));
});

test("an unreadable image, a region or white-point box outside the image, or a mask including no pixel exits 2 invalid_input naming the field", async () => {
  const d = await dir();
  const file = join(d, "ref.png");
  await writeFile(file, encodePng(draw(art)));
  await writeFile(join(d, "bad.png"), "not an image");
  await writeFile(join(d, "empty.png"), encodePng(createRaster(W, H)));
  const cases: [string, string[]][] = [
    ["--image", ["--image", join(d, "bad.png")]],
    ["--image", ["--image", `${file}#xywh=150,0,60,10`]],
    ["--white-point", ["--image", file, "--white-point", `190,0,11,5`]],
    ["--image", ["--image", `${file}#mask=${join(d, "empty.png")}`]],
    ["--colours", ["--image", file, "--colours", "0"]],
  ];
  for (const [field, args] of cases) {
    const r = await cli(["look", "sample", "--segment", "none", ...args, "--json"]);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    const error = doc(r.stdout)["error"];
    assert.equal(error.code, "invalid_input");
    assert.ok(error.message.includes(field), error.message);
  }
});

test("given no mask, look sample segments the framed image, writes the preview, and measures what look segment's source measures", async () => {
  const d = await dir();
  const file = join(d, "framed.png");
  const framed = (x: number, y: number) =>
    x < 30 || y < 30 || x >= 170 || y >= 170
      ? [30, 90, 160]
      : x < 45 || y < 45 || x >= 155 || y >= 155
        ? [90, 40, 20]
        : art(x, y);
  await writeFile(file, encodePng(draw(framed)));
  const { out } = await sample(file, "--exclude", "0,0,4,4");
  assert.equal(out.preview, join(d, "framed.preview.png"));
  assert.ok(existsSync(out.preview) && existsSync(out.mask));
  assert.deepEqual(
    out.parts.map((p: { role: string }) => p.role),
    ["art", "background", "frame", "excluded"],
  );
  assert.deepEqual(out.parts[0].box, { x: 45, y: 45, w: 110, h: 110 });
  const segmented = await cli([
    "look",
    "segment",
    "--image",
    file,
    "--exclude",
    "0,0,4,4",
    "--out",
    join(d, "own", "m.png"),
    "--json",
  ]);
  const { out: given } = await sample(doc(segmented.stdout)["source"]);
  assert.deepEqual(out.look, given.look);
  assert.deepEqual(out.colours, given.colours);
  const r = await cli([
    "look",
    "sample",
    "--image",
    file,
    "--segment",
    "none",
    "--exclude",
    "0,0,4,4",
    "--json",
  ]);
  assert.equal(doc(r.stdout)["error"].code, "invalid_input");
});
