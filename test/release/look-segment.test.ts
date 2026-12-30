/**
 * `look segment` on generated images: the background field and a frame band are left out of
 * the mask, marks override detection, the preview and boxes, `source` read through its suffix,
 * determinism, refusals and the MCP tool.
 */
import "../fixtures/command-directory.ts";
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import {
  createRaster,
  decodeImage,
  encodePng,
  getPixel,
  setPixel,
} from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { crop, readSourceImage } from "../../src/image/region.ts";
import { cli } from "../../src/testing/cli.ts";
import { connectMcp } from "../../src/testing/mcp.ts";

const [W, H] = [200, 160];
const FIELD = [30, 90, 160, 255];
const BAND = [240, 235, 220, 255];
/** The art's true bounds; the band is the 20 px around it. */
const ART = { x: 50, y: 40, w: 100, h: 80 };
const PALETTE = [
  [200, 40, 40, 255],
  [230, 200, 30, 255],
  [40, 160, 60, 255],
  [120, 40, 140, 255],
];

const inArt = (x: number, y: number) =>
  x >= ART.x && y >= ART.y && x < ART.x + ART.w && y < ART.y + ART.h;
const inBand = (x: number, y: number) =>
  x >= ART.x - 20 && y >= ART.y - 20 && x < ART.x + ART.w + 20 && y < ART.y + ART.h + 20;
const artColour = (x: number, y: number) => PALETTE[(Math.floor(x / 10) + Math.floor(y / 10)) % 4]!;

/** A seeded generator (mulberry32) for the band's irregular inner edge. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Art on a solid field; with `frame`, inside a 20 px band; with `noise`, the band's inner edge
 * moved in or out by up to 6 px, a run of 1 to 4 px at a time.
 */
function draw(frame: boolean, noise = false): Raster {
  const offsets = new Map<string, number>();
  if (noise) {
    const next = random(932);
    for (const [side, length] of [
      ["top", ART.w],
      ["bottom", ART.w],
      ["left", ART.h],
      ["right", ART.h],
    ] as const) {
      let i = 0;
      while (i < length) {
        const run = 1 + Math.floor(next() * 4);
        const o = Math.floor(next() * 13) - 6;
        for (let k = i; k < Math.min(length, i + run); k++) offsets.set(`${side}${k}`, o);
        i += run;
      }
    }
  }
  /** How far (x, y) lies inside the art from its nearest side, and that side's offset. */
  const edge = (x: number, y: number) => {
    const cx = Math.min(Math.max(x - ART.x, 0), ART.w - 1);
    const cy = Math.min(Math.max(y - ART.y, 0), ART.h - 1);
    const sides: [number, string][] = [
      [y - ART.y, `top${cx}`],
      [ART.y + ART.h - 1 - y, `bottom${cx}`],
      [x - ART.x, `left${cy}`],
      [ART.x + ART.w - 1 - x, `right${cy}`],
    ];
    const [depth, key] = sides.reduce((a, b) => (b[0] < a[0] ? b : a));
    return { depth, offset: offsets.get(key) ?? 0 };
  };
  const r = createRaster(W, H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let colour = FIELD;
      if (frame && inBand(x, y)) {
        const { depth, offset } = edge(x, y);
        colour = depth >= offset ? artColour(x, y) : BAND;
        if (!noise) colour = inArt(x, y) ? artColour(x, y) : BAND;
      } else if (inArt(x, y)) colour = artColour(x, y);
      setPixel(r, x, y, colour);
    }
  return r;
}

async function dir() {
  return realpathSync(await mkdtemp(join(tmpdir(), "look-segment-")));
}

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
const doc = (stdout: string): Record<string, any> => JSON.parse(stdout);

async function segment(image: Raster, extra: string[] = [], at?: string) {
  const d = at ?? (await dir());
  const file = join(d, "ref.png");
  await writeFile(file, encodePng(image));
  const out = join(d, "ref.mask.png");
  const r = await cli(["look", "segment", "--image", file, "--out", out, ...extra, "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const mask = decodeImage(new Uint8Array(await readFile(out)));
  const inside = (x: number, y: number) => getPixel(mask, x, y)[3] === 255;
  return { d, file, out, json: doc(r.stdout), stdout: r.stdout, mask, inside };
}

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
const part = (json: Record<string, any>, role: string) =>
  json["parts"].find((p: { role: string }) => p.role === role);

test("the solid field touching every edge is background and outside the mask; the shares sum to 1", async () => {
  const s = await segment(draw(false));
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) assert.equal(s.inside(x, y), inArt(x, y), `pixel ${x},${y}`);
  assert.deepEqual(
    s.json["parts"].map((p: { role: string }) => p.role),
    ["art", "background", "frame", "excluded"],
  );
  assert.deepEqual(part(s.json, "background").box, { x: 0, y: 0, w: W, h: H });
  assert.deepEqual(part(s.json, "frame"), { role: "frame", share: 0, box: null });
  const total = s.json["parts"].reduce((sum: number, p: { share: number }) => sum + p.share, 0);
  assert.ok(Math.abs(total - 1) < 1e-12, String(total));
});

test("a 20 px band of a second colour is frame and outside the mask; the art box lies within 2 px of the art; source measures the same pixels as the full-size mask", async () => {
  const s = await segment(draw(true));
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) assert.equal(s.inside(x, y), inArt(x, y), `pixel ${x},${y}`);
  const frame = part(s.json, "frame");
  assert.deepEqual(frame.box, { x: ART.x - 20, y: ART.y - 20, w: ART.w + 40, h: ART.h + 40 });
  assert.equal(frame.share, ((ART.w + 40) * (ART.h + 40) - ART.w * ART.h) / (W * H));
  const box = part(s.json, "art").box;
  for (const [got, want] of [
    [box.x, ART.x],
    [box.y, ART.y],
    [box.x + box.w, ART.x + ART.w],
    [box.y + box.h, ART.y + ART.h],
  ])
    assert.ok(Math.abs(got - want) <= 2, `${got} vs ${want}`);

  const artMask = join(s.d, "ref.mask.art.png");
  assert.equal(
    s.json["source"],
    `${s.file}#xywh=${box.x},${box.y},${box.w},${box.h}&mask=${artMask}`,
  );
  const viaSource = await readSourceImage(s.json["source"], "--source");
  const viaFull = await readSourceImage(`${s.file}#mask=${s.out}`, "--source");
  const full = decodeImage(viaFull.bytes);
  const cropped = crop(full, { x: box.x, y: box.y, width: box.w, height: box.h });
  assert.deepEqual(decodeImage(viaSource.bytes), cropped);
  // The crop drops no included pixel: every opaque pixel of the full read lies in the box.
  const opaque = (r: Raster) => r.data.filter((_, i) => i % 4 === 3 && r.data[i] !== 0).length;
  assert.equal(opaque(cropped), opaque(full));
});

test("with the band's inner edge made irregular by seeded noise, at least 98% of the band is outside the mask and 98% of the art inside", async () => {
  const image = draw(true, true);
  const s = await segment(image);
  const band = BAND.slice(0, 3).join();
  let [bandOut, bandAll, artIn, artAll] = [0, 0, 0, 0];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (!inBand(x, y)) continue;
      if (getPixel(image, x, y).slice(0, 3).join() === band) {
        bandAll++;
        if (!s.inside(x, y)) bandOut++;
      } else {
        artAll++;
        if (s.inside(x, y)) artIn++;
      }
    }
  assert.ok(bandOut / bandAll >= 0.98, `band ${bandOut}/${bandAll}`);
  assert.ok(artIn / artAll >= 0.98, `art ${artIn}/${artAll}`);
});

test("an --exclude box is excluded and outside the mask, an --include box inside it, and an exclude wins where they overlap; the preview dims and outlines", async () => {
  const d = await dir();
  const previewPath = join(d, "preview.png");
  const s = await segment(
    draw(true),
    [
      ...["--exclude", "60,50,20,10", "--include", "5,5,10,10", "--include", "70,55,40,10"],
      ...["--preview", previewPath],
    ],
    d,
  );
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const excluded = x >= 60 && x < 80 && y >= 50 && y < 60;
      const included =
        (x >= 5 && x < 15 && y >= 5 && y < 15) || (x >= 70 && x < 110 && y >= 55 && y < 65);
      assert.equal(s.inside(x, y), !excluded && (included || inArt(x, y)), `pixel ${x},${y}`);
    }
  assert.deepEqual(part(s.json, "excluded").box, { x: 60, y: 50, w: 20, h: 10 });
  assert.equal(part(s.json, "excluded").share, 200 / (W * H));
  assert.deepEqual(part(s.json, "art").box, {
    x: 5,
    y: 5,
    w: ART.x + ART.w - 5,
    h: ART.y + ART.h - 5,
  });

  assert.equal(s.json["preview"], previewPath);
  const preview = decodeImage(new Uint8Array(await readFile(previewPath)));
  assert.deepEqual([preview.width, preview.height], [W, H]);
  const dim = (v: number) => Math.floor((v * 35) / 100);
  assert.deepEqual(getPixel(preview, 0, 0), [...FIELD.slice(0, 3).map(dim), 255]);
  assert.deepEqual(getPixel(preview, 65, 55), [...artColour(65, 55).slice(0, 3).map(dim), 255]);
  assert.deepEqual(getPixel(preview, ART.x, ART.y + 40), [255, 0, 255, 255]);
  assert.deepEqual(getPixel(preview, ART.x + 50, ART.y + 40), artColour(ART.x + 50, ART.y + 40));
});

test("the same inputs give byte-identical mask, preview and JSON", async () => {
  const d = await dir();
  const args = ["--exclude", "60,50,20,10", "--preview", join(d, "p.png")];
  const first = await segment(draw(true, true), args, d);
  const bytes = async () =>
    Promise.all(["ref.mask.png", "ref.mask.art.png", "p.png"].map((f) => readFile(join(d, f))));
  const before = await bytes();
  const second = await segment(draw(true, true), args, d);
  assert.equal(second.stdout, first.stdout);
  assert.deepEqual(await bytes(), before);
});

// These cases read identical pixels but own their output and collision paths.
const framedPng = encodePng(draw(true));

test("a #xywh= region is segmented alone, its mask the region's size and its boxes in the file's pixels", async () => {
  const d = await dir();
  const file = join(d, "ref.png");
  await writeFile(file, framedPng);
  const out = join(d, "m.png");
  const r = await cli([
    "look",
    "segment",
    "--image",
    `${file}#xywh=10,10,180,140`,
    "--out",
    out,
    "--json",
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const json = doc(r.stdout);
  const mask = decodeImage(new Uint8Array(await readFile(out)));
  assert.deepEqual([mask.width, mask.height], [180, 140]);
  assert.deepEqual(part(json, "art").box, ART);
  const box = part(json, "art").box;
  assert.equal(
    json["source"],
    `${file}#xywh=${box.x},${box.y},${box.w},${box.h}&mask=${join(d, "m.art.png")}`,
  );
  // source equals the region read with the full region-size mask, cropped to the art box
  // (taken in the region's own pixels, so a swapped region-local/file-pixel offset fails).
  const viaSource = decodeImage((await readSourceImage(json["source"], "--source")).bytes);
  const viaRegion = decodeImage(
    (await readSourceImage(`${file}#xywh=10,10,180,140&mask=${out}`, "--source")).bytes,
  );
  const cropped = crop(viaRegion, { x: box.x - 10, y: box.y - 10, width: box.w, height: box.h });
  assert.deepEqual([viaSource.width, viaSource.height], [ART.w, ART.h]);
  assert.deepEqual(viaSource, cropped);
});

test("an unreadable image, a box outside it or no art left exits 2 invalid_input naming the field, and writes nothing", async () => {
  const d = await dir();
  const file = join(d, "ref.png");
  await writeFile(file, framedPng);
  await writeFile(join(d, "bad.png"), "not an image");
  const out = join(d, "m.png");
  const cases: [string, string[]][] = [
    ["--image", ["--image", join(d, "missing.png")]],
    ["--image", ["--image", join(d, "bad.png")]],
    ["--image", ["--image", `${file}#xywh=150,10,60,10`]],
    ["--exclude", ["--image", file, "--exclude", `190,10,11,5`]],
    ["--include", ["--image", file, "--include", "1,2,3"]],
    ["--image", ["--image", file, "--exclude", `0,0,${W},${H}`]],
  ];
  for (const [field, args] of cases) {
    const r = await cli(["look", "segment", ...args, "--out", out, "--json"]);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    const error = doc(r.stdout)["error"];
    assert.equal(error.code, "invalid_input");
    assert.ok(error.message.includes(field), error.message);
    assert.equal(existsSync(out), false);
  }
});

test("output paths that collide with each other or the image, or an art mask path holding #, exit 2 invalid_input naming the option, and write nothing", async () => {
  const d = await dir();
  const file = join(d, "ref.png");
  const bytes = framedPng;
  await writeFile(file, bytes);
  await writeFile(join(d, "m.art.png"), bytes);
  // Other spellings of ref.png: a symlink to it, and a path through a symlinked directory.
  await symlink(file, join(d, "link.png"));
  await mkdir(join(d, "sub"));
  await symlink(d, join(d, "sub", "up"));
  const cases: [string, string[]][] = [
    ["--out", ["--image", file, "--out", file]],
    ["--out", ["--image", join(d, "m.art.png"), "--out", join(d, "m.png")]],
    ["--preview", ["--image", file, "--out", join(d, "n.png"), "--preview", join(d, "n.art.png")]],
    ["--preview", ["--image", file, "--out", join(d, "n.png"), "--preview", join(d, "n.png")]],
    ["--preview", ["--image", file, "--out", join(d, "n.png"), "--preview", file]],
    ["--out", ["--image", file, "--out", join(d, "a b#c.png")]],
    ["--out", ["--image", file, "--out", join(d, "link.png")]],
    ["--out", ["--image", join(d, "link.png"), "--out", file]],
    ["--preview", ["--image", file, "--out", join(d, "n.png"), "--preview", join(d, "link.png")]],
    [
      "--preview",
      ["--image", file, "--out", join(d, "n.png"), "--preview", join(d, "sub", "up", "n.png")],
    ],
  ];
  for (const [option, args] of cases) {
    const r = await cli(["look", "segment", ...args, "--json"]);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    const error = doc(r.stdout)["error"];
    assert.equal(error.code, "invalid_input");
    assert.ok(error.message.startsWith(option), error.message);
    assert.deepEqual(new Uint8Array(await readFile(file)), bytes);
    assert.deepEqual(new Uint8Array(await readFile(join(d, "m.art.png"))), bytes);
    for (const name of ["m.png", "n.png", "n.art.png", "a b#c.art.png", "link.art.png"])
      assert.equal(existsSync(join(d, name)), false, name);
  }
});

test("the look_segment MCP tool writes the mask and returns the parts", async () => {
  const d = await dir();
  const file = join(d, "ref.png");
  await writeFile(file, framedPng);
  const client = new Client({ name: "test", version: "1" });
  await connectMcp(client, { target: d });
  const result = await client.callTool({
    name: "look_segment",
    arguments: { image: file, out: join(d, "m.png"), exclude: ["60,50,20,10"] },
  });
  await client.close();
  const json = result.structuredContent as Record<string, unknown>;
  assert.deepEqual(part(json, "excluded").box, { x: 60, y: 50, w: 20, h: 10 });
  assert.equal(
    json["source"],
    `${file}#xywh=${ART.x},${ART.y},${ART.w},${ART.h}&mask=${join(d, "m.art.png")}`,
  );
  assert.ok(existsSync(join(d, "m.art.png")));
});
