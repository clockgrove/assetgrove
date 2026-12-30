/**
 * A source image's mask: `<file>#mask=<m.png>`, alone or after a region with `&`. Excluded
 * pixels turn transparent, records name the mask, a bad mask exits 2, a file named as written wins.
 */
import "../fixtures/temporary-cwd.ts";
import "../fixtures/env.ts";
import { inProject } from "../fixtures/request-change.ts";
import { approve, approveProfile } from "../fixtures/env.ts";
import { gitTarget } from "../fixtures/git.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { PNG } from "pngjs";
import {
  createRaster,
  decodeImage,
  encodePng,
  encodeReferencePng,
  setPixel,
} from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { sha256 } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import { drawSubject, syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const SCRIPT = fileURLToPath(new URL("../fixtures/turnaround-script.ts", import.meta.url));
approve(SCRIPT);

/** Whether mask pixel (x, y) is inside: a diagonal half, so a misplaced mask shows. */
const inside = (x: number, y: number) => x > y;

/** A mask, 128 inside and 127 outside: in alpha (RGBA), or with `grey` in the value (colour type 0). */
function maskPng(width: number, height: number, grey = false): Uint8Array {
  const r = createRaster(width, height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const v = inside(x, y) ? 128 : 127;
      setPixel(r, x, y, grey ? [v, v, v, 255] : [0, 0, 0, v]);
    }
  const png = { ...r, data: Buffer.from(r.data) } as PNG;
  return grey ? PNG.sync.write(png, { colorType: 0 }) : encodePng(r);
}

/** `src`'s box at (`x0`, `y0`), transparent black wherever `inside` is false. */
function masked(src: Raster, x0: number, y0: number, width: number, height: number): Raster {
  const out = createRaster(width, height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (inside(x, y)) {
        const from = ((y0 + y) * src.width + x0 + x) * 4;
        out.data.set(src.data.subarray(from, from + 4), (y * width + x) * 4);
      }
  return out;
}

async function world() {
  const w = await syntheticWorld();
  const dir = realpathSync(w.dir);
  gitTarget(dir);
  const bible = await syntheticBibleMd(w);
  const profile = join(dir, "profile.json");
  await writeFile(profile, JSON.stringify(w.profile));
  approveProfile(w.profile, { targetDir: dir });
  return { dir, bible, profile, runs: join(dir, "runs") };
}

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
const doc = (stdout: string): Record<string, any> => JSON.parse(stdout);

test("stage-source with a mask stages alpha 0 exactly where the mask excludes and records the mask; a region joins with &; a file named as written is read whole", async () => {
  const w = await world();
  const image = drawSubject(64);
  const file = join(w.dir, "art.png");
  await writeFile(file, encodePng(image));
  const rgba = maskPng(64, 64);
  const grey = maskPng(32, 32, true);
  await writeFile(join(w.dir, "m.png"), rgba);
  await writeFile(join(w.dir, "g.png"), grey);
  const stage = async (source: string, size: number) => {
    const spec = join(w.dir, `still-${size}.json`);
    const frames = { width: size, height: size };
    await writeFile(spec, JSON.stringify({ kind: "still", assetId: "crate", frames }));
    const r = await inProject(w.dir, () =>
      cli([
        ...["stage-source", "--source", source, "--spec", spec, "--profile", w.profile],
        ...["--runs", w.runs, "--digital-source-type", "digitalCreation", "--json"],
      ]),
    );
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const run = doc(r.stdout);
    const c1 = new Uint8Array(await readFile(join(run["runDir"], "c1.png")));
    return { staged: decodeImage(c1), sourceFile: run["sourceFile"] };
  };

  const alone = await stage(`${file}#mask=m.png`, 64);
  assert.deepEqual(alone.staged, masked(image, 0, 0, 64, 64));
  assert.deepEqual(alone.sourceFile.mask, { path: "m.png", sha256: sha256(rgba) });
  assert.equal(alone.sourceFile.sha256, sha256(encodePng(image)));

  const joined = await stage(`${file}#xywh=16,8,32,32&mask=g.png`, 32);
  assert.deepEqual(joined.staged, masked(image, 16, 8, 32, 32));
  assert.equal(joined.sourceFile.region, "xywh=16,8,32,32");
  assert.deepEqual(joined.sourceFile.mask, { path: "g.png", sha256: sha256(grey) });

  const literal = join(w.dir, "whole.png#mask=m.png");
  await writeFile(literal, encodePng(image));
  const whole = await stage(literal, 64);
  assert.deepEqual(whole.staged, image);
  assert.equal(whole.sourceFile.mask, undefined);
});

test("turnaround --photo with a mask sends the masked pixels and records the mask beside the photo", async () => {
  const w = await world();
  const scene = drawSubject(160);
  const bytes = encodePng(scene);
  await writeFile(join(w.dir, "scene.png"), bytes);
  const mask = maskPng(160, 160);
  await writeFile(join(w.dir, "m.png"), mask);
  const r = await inProject(w.dir, () =>
    cli([
      ...["turnaround", "--subject", "fern", "--photo", "scene.png#mask=m.png"],
      ...["--bible", w.bible, "--profile", w.profile, "--runs", w.runs, "--candidates", "1"],
      ...["--provider-script", SCRIPT, "--json"],
    ]),
  );
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r.stdout);
  assert.deepEqual(run["candidates"][0].calls[0].referenceHashes, [
    sha256(encodeReferencePng(masked(scene, 0, 0, 160, 160))),
  ]);
  const record = JSON.parse(await readFile(join(run["runDir"], "turnaround.json"), "utf8"));
  const photo = { label: "photo 1", sha256: sha256(bytes), mediaType: "image/png" };
  assert.deepEqual(record.photos, [{ ...photo, mask: { path: "m.png", sha256: sha256(mask) } }]);
});

test("import --sheet with a mask records the mask's path and sha256 beside the sheet's", async () => {
  const w = await world();
  await writeFile(w.profile, JSON.stringify(libraryProfile()));
  const { png } = syntheticSheet();
  const { width, height } = decodeImage(png);
  const mask = encodePng({ width, height, data: new Uint8Array(width * height * 4).fill(255) });
  await writeFile(join(w.dir, "sheet.png"), png);
  await writeFile(join(w.dir, "m.png"), mask);
  const r = await inProject(w.dir, () =>
    cli([
      ...["import", "--sheet", "sheet.png#mask=m.png", "--profile", w.profile, "--asset", "fern"],
      ...["--tool", "synthetic", "--no-propose", "--imports", join(w.dir, "imports"), "--json"],
    ]),
  );
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(doc(r.stdout)["sheet"].mask, { path: "m.png", sha256: sha256(mask) });
});

test("a mask of the wrong size, including no pixel, unreadable, or a malformed suffix exits 2 invalid_input naming the option, and writes nothing", async () => {
  const w = await world();
  await writeFile(join(w.dir, "art.png"), encodePng(drawSubject(64)));
  await writeFile(join(w.dir, "m.png"), maskPng(64, 64));
  await writeFile(join(w.dir, "empty.png"), encodePng(createRaster(64, 64)));
  await writeFile(join(w.dir, "small.png"), maskPng(32, 32));
  await writeFile(join(w.dir, "not.png"), "not a png");
  const spec = join(w.dir, "still.json");
  await writeFile(spec, JSON.stringify({ kind: "still", assetId: "crate" }));
  const cases: [string, string[]][] = [
    ["--source", ["stage-source", "--source", "art.png#mask=small.png", "--spec", spec]],
    // A region's mask is the region's size, not the image's.
    ["--source", ["stage-source", "--source", "art.png#xywh=0,0,32,32&mask=m.png", "--spec", spec]],
    ["--photo", ["turnaround", "--subject", "fern", "--photo", "art.png#mask=empty.png"]],
    ["--sheet", ["import", "--sheet", "art.png#mask=not.png", "--asset", "crate", "--tool", "b"]],
    ["--sheet", ["import", "--sheet", "art.png#mask=gone.png", "--asset", "crate", "--tool", "b"]],
    [
      "--key-pose",
      [
        ...["fix-frame", "--key-pose", "art.png#xywh=0,0,8,8&mask=", "--strip", "art.png"],
        ...["--family", "idle", "--frame", "1", "--out", w.runs],
      ],
    ],
  ];
  for (const [option, args] of cases) {
    const extra = option === "--photo" ? ["--bible", w.bible, "--provider-script", SCRIPT] : [];
    const r = await inProject(w.dir, () =>
      cli([...args, ...extra, "--profile", w.profile, "--runs", w.runs, "--json"]),
    );
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    const error = doc(r.stdout)["error"];
    assert.equal(error.code, "invalid_input");
    assert.ok(error.message.includes(option), error.message);
    assert.equal(existsSync(w.runs), false);
  }
  const client = new Client({ name: "test", version: "1" });
  await connectMcp(client, { target: w.dir });
  const viaMcp = await client.callTool({
    name: "stage_source",
    arguments: {
      source: `${join(w.dir, "art.png")}#mask=${join(w.dir, "small.png")}`,
      spec,
      profile: w.profile,
      runs: w.runs,
    },
  });
  const error = (viaMcp.structuredContent as { error: { code: string; message: string } }).error;
  assert.equal(error.code, "invalid_input");
  assert.ok(error.message.includes("--source"), error.message);
  assert.equal(existsSync(w.runs), false);
  await client.close();
});
