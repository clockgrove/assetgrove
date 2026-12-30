import { isolatedCli } from "../fixtures/isolated-cli.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { InputError } from "../../src/errors.ts";
import { webpFrameMs } from "../../src/image/webp.ts";
import { cli } from "../../src/testing/cli.ts";
import { DEFAULT_FAMILIES, syntheticSheet } from "../fixtures/sheet.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

isolatedCli();

const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));

const idleSheet = syntheticSheet({ families: DEFAULT_FAMILIES.slice(0, 1), columns: 4 }).png;
async function sheet(durationMs?: number, second?: number) {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "frame-time-")));
  const target = join(root, "target");
  await mkdir(target);
  const presets = ["manifest", "atlas-json", "aseprite-json", "atlas-pack"];
  const profile = syntheticProfile({
    frames: { width: 32, height: 32, maxEdge: 256, durationMs },
    style: { alpha: { mode: "soft" }, color: { rule: "full" } },
    manifest: {
      ...(syntheticProfile().manifest as Record<string, unknown>),
      style: "{{profile.style?}}",
    },
    handoff: presets.map((preset) => ({ preset })),
  });
  approveProfile(profile, { targetDir: target });
  const source = join(root, "sheet.png");
  const path = join(root, "profile.json");
  await writeFile(
    source,
    second === undefined
      ? idleSheet
      : syntheticSheet({ families: DEFAULT_FAMILIES.slice(0, 2) }).png,
  );
  await writeFile(path, JSON.stringify(profile));
  const imported = await cli([
    "import",
    ...["--sheet", source, "--profile", path],
    ...["--asset", "fern", "--tool", "hand drawn", "--no-propose"],
    ...["--digital-source-type", "digitalCreation", "--imports", join(root, "imports")],
    "--json",
  ]);
  assert.equal(imported.code, 0, imported.stdout + imported.stderr);
  const dir: string = JSON.parse(imported.stdout).importDir;
  const grouping = join(root, "grouping.json");
  const rest = [5, 6, 7, 8, 9, 10];
  const idle = { name: "idle", frames: [1, 2, 3, 4], template: "idle", reason: "standing" };
  const walk = { name: "walk", frames: rest, durationMs: second, reason: "walking" };
  const families = second === undefined ? [idle] : [idle, walk];
  await writeFile(grouping, JSON.stringify({ status: "confirmed", families, unassigned: [] }));
  const args = ["--import", dir, "--target", target, "--grouping", grouping];
  const result = await cli(["write-families", ...args, "--json"]);
  return { dir, target, result, profile: path };
}

async function webp(dir: string, ms: number) {
  const bytes = await readFile(join(dir, "idle.webp"));
  assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
  const times = [];
  for (let i = 12; i < bytes.length; ) {
    const size = bytes.readUInt32LE(i + 4);
    if (bytes.toString("ascii", i, i + 4) === "ANMF") times.push(bytes.readUIntLE(i + 20, 3));
    i += 8 + size + (size % 2);
  }
  assert.deepEqual(times, [ms, ms, ms, ms]);
}

async function atlases(target: string, ms: number, compact = false) {
  const strip = join(target, "assets/source/fern/idle");
  const plain = await json(strip + ".atlas.json");
  const ase = await json(strip + ".aseprite.json");
  const pack = await json(join(target, "atlas/sprites.json"));
  const durations = (frames: { duration?: number }[]) => frames.map((f) => f.duration);
  const expected = [ms, ms, ms, ms];
  assert.deepEqual(durations(ase.frames), expected);
  assert.deepEqual(durations(pack.textures[0].frames), expected);
  const times = durations(Object.values(plain.frames));
  assert.deepEqual(times, compact ? expected.map(() => undefined) : expected);
}

async function qa(dir: string, ms: number, profile?: string) {
  const out = join(dir, "qa");
  const result = await cli([
    "animation-qa",
    ...(profile
      ? ["--strip", join(dir, "preview", "idle.png"), "--family", "idle", "--profile", profile]
      : ["--import", dir]),
    ...["--out", out, "--no-vision"],
    "--json",
  ]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).families[0].passed, true);
  await webp(out, ms);
}

let fractionalSheet: ReturnType<typeof sheet> | undefined;
const fractional = () => (fractionalSheet ??= sheet(83.333));
test("write records fractional import and its WebP", async () => {
  const { dir, result } = await fractional();
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.deepEqual((await json(join(dir, "import.json"))).written[0].families, ["idle"]);
  await webp(join(dir, "preview"), 83);
});

test("qa follows the checks for a fractional strip", async () => {
  const { dir, profile } = await fractional();
  await qa(dir, 83, profile);
});
test("a direct import preview keeps its layout without profile frames", async () => {
  const { dir, profile } = await sheet(83);
  const changed = await json(profile);
  delete changed.frames;
  await writeFile(profile, JSON.stringify(changed));
  await qa(dir, 83, profile);
});

test("a direct import preview uses its recorded time and a loose copy uses the profile", async () => {
  const { dir, profile } = await sheet(83);
  const changed = await json(profile);
  changed.frames.durationMs = 250;
  await writeFile(profile, JSON.stringify(changed));
  await qa(dir, 83, profile);
  const loose = join(dir, "loose");
  await mkdir(join(loose, "preview"), { recursive: true });
  await copyFile(join(dir, "preview", "idle.png"), join(loose, "preview", "idle.png"));
  await qa(loose, 250, profile);
});
test("atlases round 83.333 to 83", async () => {
  await atlases((await fractional()).target, 83);
});
test("half milliseconds round up in previews and atlases", async () => {
  const { dir, target, result } = await sheet(62.5);
  assert.equal(result.code, 0, result.stdout);
  await webp(join(dir, "preview"), 63);
  await atlases(target, 63);
  await qa(dir, 63);
});
test("default playback is 100 ms", async () => {
  const { dir, target } = await sheet();
  await webp(join(dir, "preview"), 100);
  await atlases(target, 100);
  await qa(dir, 100);
});
test("whole milliseconds retain the existing playback and compact atlas", async () => {
  for (const ms of [100, 250]) {
    const { dir, target, result } = await sheet(ms);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    await webp(join(dir, "preview"), ms);
    await atlases(target, ms, true);
  }
});

test("minimum preview time is one rounded millisecond", async () => {
  assert.throws(() => webpFrameMs(0.083), InputError);
  assert.equal(webpFrameMs(0.5), 1);
  const { dir, target, result } = await sheet(0.5);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  await webp(join(dir, "preview"), 1);
  await atlases(target, 1);
});

test("limit rejects a later family before any write", async () => {
  assert.equal(webpFrameMs(16777214), 16777214);
  assert.equal(webpFrameMs(16777215), 16777215);
  assert.equal(webpFrameMs(16777215.49), 16777215);
  assert.throws(() => webpFrameMs(16777215.5), InputError);

  const { dir, target, result } = await sheet(100, 16777215.5);
  assert.equal(result.code, 2, result.stdout);
  assert.equal(JSON.parse(result.stdout).error.code, "invalid_input");
  assert.ok(result.stdout.includes("16777215"));
  assert.deepEqual(await readdir(target), []);
  assert.equal(existsSync(join(dir, "preview")), false);
  assert.equal((await json(join(dir, "import.json"))).written, undefined);
});
