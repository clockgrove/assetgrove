/**
 * The Godot pack's usage scan on a synthetic project: the references it finds by path and UID,
 * what it marks unresolved or unreadable, the cache it invalidates on an edit or a new revision,
 * and that the scan leaves the target as it was.
 */
import assert from "node:assert/strict";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type {
  ExtensionContext,
  TargetEntry,
  TargetRead,
  UsageContext,
} from "@clockgrove/assetgrove/extension";
import { extensionContext, sampleProfile } from "@clockgrove/assetgrove/testing";
import { audioPreset } from "../src/audio.ts";
import { gltfPreset } from "../src/gltf.ts";
import { spriteFramesPreset } from "../src/sprite-frames.ts";
import { tileSetPreset } from "../src/tile-set.ts";
import { parseText, scanUsage } from "../src/usage.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "usage");
const MEDIA = "game/characters/fern.png";

let target = "";
before(async () => {
  target = realpathSync(await mkdtemp(join(tmpdir(), "godot-usage-")));
  await cp(FIXTURE, join(target, "game"), { recursive: true });
  // Binary files the repository keeps out of the fixture: .png is routed to Git LFS.
  await writeFile(join(target, MEDIA), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(join(target, "game/characters/rock.png"), new Uint8Array([0x89, 0x50]));
  await writeFile(join(target, "game/scenes/old.scn"), new Uint8Array([0x52, 0x53, 0x43, 0x4e]));
  await mkdir(join(target, "game/.godot/imported"), { recursive: true });
  await writeFile(
    join(target, "game/.godot/imported/cache.tscn"),
    `[node]\nx = "res://characters/fern.png"\n`,
  );
});
after(async () => {
  await rm(target, { recursive: true, force: true });
});

async function walk(dir: string, rel = ""): Promise<TargetEntry[]> {
  const found: TargetEntry[] = [];
  for (const entry of await readdir(join(dir, rel), { withFileTypes: true })) {
    const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await walk(dir, path)));
    else if (entry.isFile()) {
      const s = await stat(join(dir, path));
      found.push({ path, size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs });
    }
  }
  return found;
}

const read: TargetRead = async (path) => {
  try {
    return await readFile(join(target, path));
  } catch {
    return undefined;
  }
};

function context(revision: string, store: Map<string, unknown>): UsageContext {
  return {
    profile: sampleProfile(),
    assetId: "fern",
    media: MEDIA,
    revision,
    async list(dir) {
      const all = await walk(target);
      return dir === "" ? all : all.filter((e) => e.path.startsWith(`${dir}/`));
    },
    cache: {
      get: async (key) => store.get(key),
      set: async (key, value) => {
        store.set(key, structuredClone(value));
      },
    },
  };
}

const ALL = [
  "game/characters/fern.png.import",
  "game/characters/rock.png.import",
  "game/resources/fern_frames.tres",
  "game/resources/theme.tres",
  "game/scenes/enemy.tscn",
  "game/scenes/level.tscn",
  "game/scenes/menu.tscn",
  "game/ui/hud.tscn",
];

async function snapshot() {
  const out: Record<string, string> = {};
  for (const e of await walk(target))
    out[e.path] = `${e.mtimeMs}:${(await readFile(join(target, e.path))).toString("base64")}`;
  return out;
}

test("finds the references by path and UID, and marks the unresolved and unreadable ones", async () => {
  const before = await snapshot();
  const { report } = await scanUsage(context("r1", new Map()), "game", read);
  assert.deepEqual(report, {
    asset: { path: "res://characters/fern.png", uid: "uid://b1fern" },
    references: [
      {
        file: "game/resources/fern_frames.tres",
        line: 3,
        path: "res://characters/fern.png",
        status: "resolved",
        locations: [`sub_resource "AtlasTexture_a" atlas`],
      },
      {
        file: "game/resources/theme.tres",
        line: 3,
        path: "res://missing/gone.png",
        uid: "uid://b1gone",
        status: "unresolved",
        locations: ["resource icon"],
        reason: "its UID and path resolve to nothing in the project",
      },
      {
        file: "game/scenes/level.tscn",
        line: 3,
        path: "res://characters/fern.png",
        uid: "uid://b1fern",
        status: "resolved",
        locations: [`node "Level/Player/Sprite" texture`],
      },
      {
        file: "game/scenes/menu.tscn",
        line: 3,
        path: "res://old/fern.png",
        uid: "uid://b1fern",
        status: "resolved",
        locations: [`node "Menu/Icon" texture`],
      },
      {
        file: "game/scenes/old.scn",
        status: "unreadable",
        locations: [],
        reason: "a binary resource, which the scan does not read",
      },
      {
        file: "game/ui/hud.tscn",
        line: 4,
        path: "res://characters/fern.png",
        status: "resolved",
        locations: [`node "Hud" metadata/portrait`],
      },
    ],
  });
  assert.deepEqual(await snapshot(), before);
});

test("a media file outside the project has no references; an unreadable text file is marked", async () => {
  const outside = { ...context("r1", new Map()), media: "elsewhere/fern.png" };
  assert.deepEqual((await scanUsage(outside, "game", read)).report, {
    asset: { path: "elsewhere/fern.png" },
    references: [],
  });
  const refusing: TargetRead = async (path) =>
    path === "game/ui/hud.tscn" ? undefined : read(path);
  const { report } = await scanUsage(context("r1", new Map()), "game", refusing);
  assert.deepEqual(
    report.references.find((r) => r.file === "game/ui/hud.tscn"),
    {
      file: "game/ui/hud.tscn",
      status: "unreadable",
      locations: [],
      reason: "could not be read",
    },
  );
});

test("the cache is reused until a file changes, the revision changes, or there is no revision", async () => {
  const store = new Map<string, unknown>();
  const first = await scanUsage(context("r1", store), "game", read);
  assert.deepEqual(first.read, ALL);

  const again = await scanUsage(context("r1", store), "game", read);
  assert.deepEqual(again.read, []);
  assert.deepEqual(again.reused, ALL);
  assert.deepEqual(again.report, first.report);

  const menu = join(target, "game/scenes/menu.tscn");
  const before = await readFile(menu, "utf8");
  await writeFile(
    menu,
    `${before}\n[node name="Badge" type="TextureRect" parent="Icon"]\nicon = ExtResource("1_old")\n`,
  );
  const future = new Date(Date.now() + 5000);
  await utimes(menu, future, future);
  const edited = await scanUsage(context("r1", store), "game", read);
  assert.deepEqual(edited.read, ["game/scenes/menu.tscn"]);
  const entry = edited.report.references.find((r) => r.file === "game/scenes/menu.tscn");
  assert.deepEqual(entry?.locations, [`node "Menu/Icon" texture`, `node "Menu/Icon/Badge" icon`]);

  const revised = await scanUsage(context("r2", store), "game", read);
  assert.deepEqual(revised.read, ALL);
  assert.deepEqual(revised.reused, []);

  const none = context("", store);
  assert.deepEqual((await scanUsage(none, "game", read)).read, ALL);
  assert.deepEqual((await scanUsage(none, "game", read)).read, ALL);
});

test("all three presets carry the usage hook", async () => {
  const ctx: ExtensionContext = extensionContext("godot");
  for (const preset of [spriteFramesPreset(ctx), tileSetPreset(ctx), gltfPreset(ctx)]) {
    const options = preset.optionsSchema.parse({ project: "game" });
    const report = await preset.usage?.(context("r9", new Map()), options, read);
    assert.equal(report?.asset.uid, "uid://b1fern", preset.name);
    assert.ok((report?.references.length ?? 0) > 0, preset.name);
  }
});

test("a UID in a .uid sidecar, a folder path and a sub-resource path are not unresolved", async () => {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "godot-usage-resolves-")));
  try {
    await cp(FIXTURE, join(dir, "game"), { recursive: true });
    await writeFile(join(dir, MEDIA), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    await mkdir(join(dir, "game/scripts"), { recursive: true });
    await writeFile(join(dir, "game/scripts/player.gd"), "extends Node2D\n");
    await writeFile(join(dir, "game/scripts/player.gd.uid"), "uid://b1player\n");
    await writeFile(
      join(dir, "game/scenes/props.tscn"),
      [
        `[gd_scene format=3 uid="uid://b1props"]`,
        ``,
        `[node name="Props" type="Node2D"]`,
        `script = "uid://b1player"`,
        `metadata/folder = "res://characters"`,
        `metadata/folder_slash = "res://characters/"`,
        `metadata/sub = "res://scenes/level.tscn::Sub_1"`,
        `metadata/own = "res://characters/fern.png::AtlasTexture_a"`,
        `metadata/gone = "res://scenes/gone.tscn::Sub_1"`,
        ``,
      ].join("\n"),
    );
    const readDir: TargetRead = async (path) => {
      try {
        return await readFile(join(dir, path));
      } catch {
        return undefined;
      }
    };
    const ctx: UsageContext = {
      ...context("r1", new Map()),
      async list(prefix) {
        return (await walk(dir)).filter((e) => e.path.startsWith(`${prefix}/`));
      },
    };
    const { report } = await scanUsage(ctx, "game", readDir);
    assert.deepEqual(
      report.references.filter((r) => r.file === "game/scenes/props.tscn"),
      [
        {
          file: "game/scenes/props.tscn",
          line: 8,
          path: "res://characters/fern.png::AtlasTexture_a",
          status: "resolved",
          locations: [`node "Props" metadata/own`],
        },
        {
          file: "game/scenes/props.tscn",
          line: 9,
          path: "res://scenes/gone.tscn::Sub_1",
          status: "unresolved",
          locations: [`node "Props" metadata/gone`],
          reason: "its UID and path resolve to nothing in the project",
        },
      ],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a CRLF scene parses as its LF text", () => {
  const scene = [
    `[gd_scene format=3 uid="uid://b1lvl"]`,
    `[ext_resource type="Texture2D" uid="uid://b1fern" path="res://fern.png" id="1"]`,
    `[node name="Level" type="Node2D"]`,
    `[node name="Sprite" type="Sprite2D" parent="."]`,
    `texture = ExtResource("1")`,
    `metadata/portrait = "res://fern.png"`,
    "",
  ].join("\n");
  const parse = (text: string) => parseText(new TextEncoder().encode(text));
  const lf = parse(scene);
  assert.equal(lf.uid, "uid://b1lvl");
  assert.equal(lf.externals?.[0]?.uses.length, 1);
  assert.equal(lf.literals?.length, 1);
  assert.deepEqual(parse(scene.replaceAll("\n", "\r\n")), lf);
});

test("a long line of repeated text parses in linear time", () => {
  const started = performance.now();
  const lines = [
    `!${" ".repeat(50_000)}`,
    "ExtResource(!".repeat(20_000),
    `key${" ".repeat(50_000)}x`,
  ];
  for (const line of lines) parseText(new TextEncoder().encode(`[node name="N"]\n${line}\n`));
  assert.ok(performance.now() - started < 1000, `${performance.now() - started} ms`);
});

test("WAV delivery reports the master without writing to the target", async (t) => {
  const scene = join(target, "game/scenes/rain.tscn");
  t.after(() => rm(scene));
  await writeFile(scene, '[node name="Rain"]\nstream = "res://rain.wav"\n');
  const before = await snapshot();
  const preset = audioPreset(extensionContext("godot"));
  const options = preset.optionsSchema.parse({ project: "game", format: "wav" });
  const ctx = { ...context("r1", new Map()), assetId: "rain", media: "game/rain.wav" };
  const report = await preset.usage!(ctx, options, read);
  assert.deepEqual(report, (await scanUsage(ctx, "game", read)).report);
  assert.ok(report.references.some((r) => r.status === "resolved" && r.path === "res://rain.wav"));
  assert.deepEqual(await snapshot(), before);
});
