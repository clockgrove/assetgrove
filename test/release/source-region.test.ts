/**
 * A source image's region named with its path (#926): `<file>#xywh=…` crops the file, the command
 * sees only the box, records name the file's sha256 with the region, a bad region exits 2 naming
 * the option before anything is spent or written, and a file named exactly as written wins.
 */
import "../fixtures/env.ts";
import { approve, approveProfile } from "../fixtures/env.ts";
import { gitTarget } from "../fixtures/git.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import {
  createRaster,
  decodeImage,
  encodePng,
  getPixel,
  setPixel,
} from "../../src/image/raster.ts";
import type { Raster } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../../src/metadata.ts";
import { sha256 } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import { syntheticStrip } from "../fixtures/strip.ts";
import {
  drawSubject,
  syntheticBibleMd,
  syntheticProfile,
  syntheticWorld,
} from "../fixtures/synthetic.ts";

const SCRIPT = fileURLToPath(new URL("../fixtures/turnaround-script.ts", import.meta.url));
approve(SCRIPT);
const ANIMATION_SCRIPT = fileURLToPath(new URL("../fixtures/animation-script.ts", import.meta.url));
approve(ANIMATION_SCRIPT);

/** `inner` drawn at (`x`, `y`) on a canvas of `width` x `height` filled with `inner`'s corner pixel. */
function placed(inner: Raster, x: number, y: number, width: number, height: number): Raster {
  const out = createRaster(width, height);
  const fill = getPixel(inner, 0, 0);
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) setPixel(out, i, j, fill);
  for (let j = 0; j < inner.height; j++)
    for (let i = 0; i < inner.width; i++) setPixel(out, x + i, y + j, getPixel(inner, i, j));
  return out;
}

/** A raster whose every pixel differs from its neighbours, so a misplaced box shows. */
function pattern(width: number, height: number): Raster {
  const r = createRaster(width, height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) setPixel(r, x, y, [x, y, (x * y) % 256, 255]);
  return r;
}

function box(src: Raster, x: number, y: number, width: number, height: number): Raster {
  const out = createRaster(width, height);
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) setPixel(out, i, j, getPixel(src, x + i, y + j));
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

test("turnaround --photo with a region sends the provider only the box and records the photo's sha256 with the region", async () => {
  const w = await world();
  const scene = drawSubject(160);
  const photo = join(w.dir, "scene.png");
  const bytes = encodePng(scene);
  await writeFile(photo, bytes);
  const r = await cli([
    ...["turnaround", "--subject", "fern", "--photo", `${photo}#xywh=percent:25,25,50,50`],
    ...["--bible", w.bible, "--profile", w.profile, "--runs", w.runs, "--candidates", "1"],
    ...["--provider-script", SCRIPT, "--json"],
  ]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const run = doc(r.stdout);
  assert.deepEqual(run["candidates"][0].calls[0].referenceHashes, [
    sha256(encodePng(box(scene, 40, 40, 80, 80))),
  ]);
  const record = JSON.parse(await readFile(join(run["runDir"], "turnaround.json"), "utf8"));
  assert.deepEqual(record.photos, [
    {
      label: "photo 1",
      sha256: sha256(bytes),
      mediaType: "image/png",
      region: "xywh=percent:25,25,50,50",
    },
  ]);
});

test("stage-source --source sheet.png#xywh=… stages a 64 x 64 candidate with the box's pixels; a file named with # as written is read whole", async () => {
  const w = await world();
  const sheet = pattern(128, 96);
  const file = join(w.dir, "sheet.png");
  await writeFile(file, encodePng(sheet));
  const spec = join(w.dir, "still.json");
  await writeFile(
    spec,
    JSON.stringify({ kind: "still", assetId: "crate", frames: { width: 64, height: 64 } }),
  );
  const stage = (source: string) =>
    cli([
      ...["stage-source", "--source", source, "--spec", spec, "--profile", w.profile],
      ...["--runs", w.runs, "--digital-source-type", "digitalCreation", "--json"],
    ]);
  const r = await stage(`${file}#xywh=32,16,64,64`);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const staged = decodeImage(
    new Uint8Array(await readFile(join(doc(r.stdout)["runDir"], "c1.png"))),
  );
  assert.deepEqual(staged, box(sheet, 32, 16, 64, 64));
  assert.equal(doc(r.stdout)["sourceFile"].region, "xywh=32,16,64,64");

  const literal = join(w.dir, "whole.png#xywh=0,0,8,8");
  const whole = pattern(64, 64);
  await writeFile(literal, encodePng(whole));
  const read = await stage(literal);
  assert.equal(read.code, 0, read.stdout + read.stderr);
  assert.equal(doc(read.stdout)["sourceFile"].region, undefined);
  const wholeStaged = join(doc(read.stdout)["runDir"], "c1.png");
  assert.deepEqual(decodeImage(new Uint8Array(await readFile(wholeStaged))), whole);
});

test("import --sheet with a region imports the box, records the file's sha256 with the region, and keeps the file's embedded AI source type", async () => {
  const w = await world();
  await writeFile(w.profile, JSON.stringify(libraryProfile()));
  const sheet = decodeImage(syntheticSheet().png);
  // A sheet marked as generated, inside a larger image; a crop carries no metadata of its own.
  const file = join(w.dir, "scan.png");
  const bytes = embedDigitalSourceType(
    encodePng(placed(sheet, 16, 8, sheet.width + 32, sheet.height + 24)),
    "image/png",
    DIGITAL_SOURCE_TYPES.generated,
  );
  await writeFile(file, bytes);
  const selector = `xywh=16,8,${sheet.width},${sheet.height}`;
  const r = await cli(
    [
      ...["import", "--sheet", `${file}#${selector}`, "--profile", w.profile, "--asset", "fern"],
      ...["--tool", "synthetic", "--no-propose", "--imports", join(w.dir, "imports")],
      ...["--digital-source-type", "digitalCreation", "--json"],
    ],
    { cwd: w.dir },
  );
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const imported = doc(r.stdout);
  assert.deepEqual(imported["sheet"], {
    path: file,
    sha256: sha256(bytes),
    mediaType: "image/png",
    tool: "synthetic",
    region: selector,
  });
  // The embedded AI mark wins over the human-made declaration, as it does for the whole file.
  assert.equal(imported["digitalSourceType"], DIGITAL_SOURCE_TYPES.generated);
  // The frames are those of the sheet alone, at the same boxes: the import saw only the region.
  const plainPath = join(w.dir, "plain.png");
  await writeFile(plainPath, syntheticSheet().png);
  const plain = await cli(
    [
      ...["import", "--sheet", plainPath, "--profile", w.profile, "--asset", "fern"],
      ...["--tool", "synthetic", "--no-propose", "--imports", join(w.dir, "imports"), "--json"],
    ],
    { cwd: w.dir },
  );
  assert.equal(plain.code, 0, plain.stdout + plain.stderr);
  const boxes = (d: ReturnType<typeof doc>) => d["frames"].map((f: { box: unknown }) => f.box);
  assert.ok(boxes(imported).length > 0);
  assert.deepEqual(boxes(imported), boxes(doc(plain.stdout)));
});

test("fix-frame --key-pose with a region edits from the box and records the file's sha256 with the region", async () => {
  const w = await world();
  const { strip } = syntheticStrip({ count: 8, style: "painterly", motion: "walk", floatFrame: 3 });
  const stripPath = join(w.dir, "walk.png");
  await writeFile(stripPath, encodePng(strip));
  const profile = {
    ...syntheticProfile(),
    frames: { width: 64, height: 64, durationMs: 100 },
  };
  await writeFile(w.profile, JSON.stringify(profile));
  await writeFile(
    `${stripPath}.provenance.json`,
    JSON.stringify({
      ...{ generator: "sheet-import", route: "import:hand", models: ["hand"], prompt: "imported" },
      ...{ parameters: {}, requestIds: [], referenceHashes: [], bibleVersion: "1" },
      ...{ license: "MIT", providerTerms: [], costUsd: 0, calls: [] },
      ...{ startedAt: "2026-11-08T00:00:00.000Z", finishedAt: "2026-11-08T00:00:00.000Z" },
    }),
  );
  // The key pose is frame 2 of a sheet of poses: the strip itself.
  const r = await cli(
    [
      ...["fix-frame", "--strip", stripPath, "--family", "walk", "--profile", w.profile],
      ...["--frame", "3", "--key-pose", `${stripPath}#xywh=64,0,64,64`],
      ...["--out", join(w.dir, "fixed"), "--provider-script", ANIMATION_SCRIPT, "--json"],
    ],
    { cwd: w.dir },
  );
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const fixed = doc(r.stdout);
  assert.deepEqual(fixed["fix"].from, {
    keyPose: { path: stripPath, sha256: sha256(encodePng(strip)), region: "xywh=64,0,64,64" },
  });
  const provenance = JSON.parse(await readFile(fixed["provenancePath"], "utf8"));
  assert.deepEqual(provenance.fixes[0].from, fixed["fix"].from);
});

test("a region outside the image, of zero size or malformed exits 2 invalid_input naming the option, and writes nothing", async () => {
  const w = await world();
  const file = join(w.dir, "sheet.png");
  await writeFile(file, encodePng(pattern(64, 64)));
  const spec = join(w.dir, "still.json");
  await writeFile(spec, JSON.stringify({ kind: "still", assetId: "crate" }));
  const cases: [string, string[]][] = [
    [
      "--photo",
      [
        "turnaround",
        "--subject",
        "fern",
        "--photo",
        `${file}#xywh=32,32,33,8`,
        "--bible",
        w.bible,
        "--profile",
        w.profile,
        "--provider-script",
        SCRIPT,
      ],
    ],
    [
      "--source",
      ["stage-source", "--source", `${file}#xywh=0,0,0,8`, "--spec", spec, "--profile", w.profile],
    ],
    [
      "--sheet",
      [
        "import",
        "--sheet",
        `${file}#xywh=1,2,3`,
        "--profile",
        w.profile,
        "--asset",
        "crate",
        "--tool",
        "brush",
      ],
    ],
    [
      "--last-frame",
      [
        "generate-sheet",
        "--technique",
        "video",
        "--first-frame",
        `${file}#xywh=0,0,64,64`,
        "--last-frame",
        `${file}#xywh=0,64,8,8`,
        "--spec",
        spec,
        "--bible",
        w.bible,
        "--profile",
        w.profile,
      ],
    ],
    [
      "--key-pose",
      [
        "fix-frame",
        "--key-pose",
        `${file}#crop=0,0,8,8`,
        "--strip",
        file,
        "--family",
        "idle",
        "--frame",
        "1",
        "--profile",
        w.profile,
        "--out",
        w.runs,
      ],
    ],
  ];
  for (const [option, args] of cases) {
    const r = await cli([...args, "--runs", w.runs, "--json"]);
    assert.equal(r.code, 2, `${option}: ${r.stdout}${r.stderr}`);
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
      source: `${file}#xywh=percent:60,0,50,10`,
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
