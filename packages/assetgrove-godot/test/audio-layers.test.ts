/**
 * The `godot:audio` layer sets with a real Godot (issue #1168): one `AudioStreamSynchronized` per set,
 * its UID kept as members join, imported and played by a headless Godot with members in step.
 * Needs Godot 4.7.2 on PATH; without it the test skips with the reason.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { after, test } from "node:test";
import type { PresetContext, ToolResult, ToolRunOptions } from "@clockgrove/assetgrove/extension";
import { extensionContext, sampleProfile, sampleWav } from "@clockgrove/assetgrove/testing";
import type { PreparedTargetWrite } from "../../../src/handoff.ts";
import { SharedPages, shareAtlasPages, writeOrder } from "../../../src/handoff/shared-pages.ts";
import { shareLayerFiles } from "../../../src/handoff/shared-pages.ts";
import { AUDIO_PRESET, audioPreset } from "../src/audio.ts";
import { findGodot } from "./helpers/godot.ts";

const { godot: GODOT, skip: SKIP } = findGodot();
const RATE = 44100;
const FRAMES = 2 * RATE;
const BIG = { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 } as const;

const stage = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-godot-layers-")));
after(() => rmSync(stage, { recursive: true, force: true }));

const entry = audioPreset(extensionContext("@clockgrove/assetgrove-godot"));
if (entry.scope === "families") throw new Error(`${AUDIO_PRESET} hands off one asset`);
const preset = entry;

const walk = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((item) => item.isFile())
    .map((item) => relative(dir, join(item.parentPath, item.name)).split(sep).join("/"));

/** Runs the tool as core's runner does: in a new scratch directory, returning what changed. */
async function runner(tool: string, run: ToolRunOptions): Promise<ToolResult> {
  const scratch = realpathSync(mkdtempSync(join(stage, "scratch-")));
  const given = new Map<string, Buffer>();
  for (const [path, content] of Object.entries(run.files ?? {})) {
    const bytes = typeof content === "string" ? Buffer.from(content) : Buffer.from(content);
    mkdirSync(dirname(join(scratch, path)), { recursive: true });
    writeFileSync(join(scratch, path), bytes);
    given.set(path, bytes);
  }
  const ran = spawnSync(GODOT!, run.args, { ...BIG, cwd: scratch, timeout: run.timeoutMs });
  const files = walk(scratch)
    .map((path) => ({ path, content: new Uint8Array(readFileSync(join(scratch, path))) }))
    .filter((f) => !given.get(f.path)?.equals(f.content));
  rmSync(scratch, { recursive: true, force: true });
  const step = { kind: "tool", tool, hash: "0".repeat(64), method: "settings" } as const;
  const [exitCode, stdout, stderr] = [ran.status ?? 1, ran.stdout ?? "", ran.stderr ?? ""];
  return { exitCode, stdout, stderr, files, step };
}

const reader = (dir: string) => async (path: string) =>
  existsSync(join(dir, path)) ? new Uint8Array(readFileSync(join(dir, path))) : undefined;

const MEMBERS = [
  { assetId: "village", path: "game/audio/village.wav", hz: 220 },
  { assetId: "village-bass", path: "game/audio/stems/village-bass.wav", hz: 110 },
  { assetId: "village-drums", path: "game/audio/village-drums.wav", hz: 330 },
];

/** A music hand-off of a member; the stem edit carries the layer set core adds to its audio facts. */
function context(member: (typeof MEMBERS)[number], set: number): PresetContext {
  const { assetId, path, hz } = member;
  const spec = { kind: "music", assetId, brief: "a calm village theme", form: "track" };
  const audio = { kind: "music", sampleRate: RATE, channels: 2, frames: FRAMES, durationS: 2 };
  const members = MEMBERS.slice(0, set).map((m) => ({ ...m, hz: undefined, frames: FRAMES }));
  const layerSet = { root: "village", members, unmeasured: [] };
  const output = { path, mediaType: "audio/wav", extension: "wav", audio };
  return {
    profile: sampleProfile(),
    context: { spec, output: { ...output, ...(set > 0 && { layerSet }) }, provenance: {} },
    manifestRel: path.replace(/\.wav$/, ".json"),
    mediaBytes: sampleWav({ frames: FRAMES, channels: 2, hz }),
    run: runner,
  };
}

async function handOff(dir: string, ctx: PresetContext, raw: object): Promise<string[]> {
  const opts = preset.optionsSchema.parse(raw);
  const files = await preset.write(ctx, opts, reader(dir));
  const media = String((ctx.context["output"] as Record<string, unknown>)["path"]);
  for (const file of [{ path: media, content: ctx.mediaBytes! }, ...files]) {
    mkdirSync(dirname(join(dir, file.path)), { recursive: true });
    writeFileSync(join(dir, file.path), file.content);
  }
  assert.deepEqual(await preset.check(ctx, opts, files, reader(dir)), []);
  return files.map((f) => f.path);
}

const SCRIPT = `extends SceneTree

func _initialize():
\tvar synced := load("res://audio/village.layers.tres") as AudioStreamSynchronized
\tprint("CLASS %s" % synced.get_class())
\tprint("COUNT %d" % synced.stream_count)
\tprint("UID %s" % ResourceUID.id_to_text(ResourceLoader.get_resource_uid("res://audio/village.layers.tres")))
\tvar paths := []
\tvar lengths := []
\tvar sum := PackedFloat32Array()
\tvar own_positions := []
\tvar rate := AudioServer.get_mix_rate()
\tvar want := int(rate)
\tsum.resize(want)
\tfor i in synced.stream_count:
\t\tvar member := synced.get_sync_stream(i)
\t\tpaths.append(member.resource_path)
\t\tlengths.append("%.3f" % member.get_length())
\t\tprint("VOLUME_%d %f" % [i, synced.get_sync_stream_volume(i)])
\t\tvar own := member.instantiate_playback()
\t\town.start(0.5)
\t\tvar mixed := own.mix_audio(1.0, want)
\t\tfor j in want:
\t\t\tsum[j] += mixed[j].x
\t\town_positions.append("%.4f" % own.get_playback_position())
\tprint("PATHS %s" % ",".join(paths))
\tprint("LENGTHS %s" % ",".join(lengths))
\tvar playback := synced.instantiate_playback()
\tplayback.start(0.5)
\tvar together := playback.mix_audio(1.0, want)
\tvar worst := 0.0
\tvar loudest := 0.0
\tfor j in want:
\t\tworst = maxf(worst, absf(together[j].x - sum[j]))
\t\tloudest = maxf(loudest, absf(together[j].x))
\tprint("PLAYBACK %s" % playback.get_class())
\tprint("POSITION %f" % playback.get_playback_position())
\tprint("OWN_POSITIONS %s" % ",".join(own_positions))
\tprint("WORST %f" % worst)
\tprint("LOUDEST %f" % loudest)
\tquit()
`;

const resource = "game/audio/village.layers.tres";
const PROJECT = `config_version=5\n\n[application]\n\nconfig/name="fixture"\n\n[editor]\n\nimport/use_multiple_threads=false\n`;
function target(): string {
  const dir = realpathSync(mkdtempSync(join(stage, "target-")));
  mkdirSync(join(dir, "game", "audio"), { recursive: true });
  writeFileSync(join(dir, "game", "project.godot"), PROJECT);
  return dir;
}

test("a layer set is one AudioStreamSynchronized whose members play in step", async (t) => {
  if (GODOT === undefined) return t.skip(SKIP!);
  const dir = target();
  const options = { project: "game" };
  assert.deepEqual(await handOff(dir, context(MEMBERS[0]!, 0), options), []);
  // The resource is beside the root's stream, whichever member's own directory.
  assert.deepEqual(await handOff(dir, context(MEMBERS[1]!, 2), options), [resource]);
  const uidOf = () =>
    /^\[gd_resource [^\]]*uid="([^"]+)"/m.exec(readFileSync(join(dir, resource), "utf8"))?.[1];
  const uid = uidOf();
  assert.ok(uid);
  // A third member joins the set: the resource lists all three and keeps its UID.
  assert.deepEqual(await handOff(dir, context(MEMBERS[2]!, 3), options), [resource]);
  assert.equal(uidOf(), uid);
  assert.ok(!walk(dir).some((path) => path.endsWith(".wav.import")));
  const project = join(dir, "game");
  const godot = (...args: string[]) =>
    spawnSync(GODOT, ["--headless", "--path", project, ...args], { ...BIG, timeout: 300_000 });
  const imported = godot("--import");
  assert.doesNotMatch(imported.stdout + imported.stderr, /ERROR/);
  assert.equal(imported.status, 0);
  writeFileSync(join(stage, "layers.gd"), SCRIPT);
  const run = godot("--script", join(stage, "layers.gd"));
  const out = run.stdout + run.stderr;
  assert.doesNotMatch(out, /ERROR/, out);
  const seen = Object.fromEntries(
    [...out.matchAll(/^([A-Z_0-9]+) (.*)$/gm)].map((m) => [m[1]!, m[2]!]),
  );
  assert.equal(seen["CLASS"], "AudioStreamSynchronized");
  assert.equal(seen["COUNT"], "3");
  assert.equal(
    seen["PATHS"],
    "res://audio/village.wav,res://audio/stems/village-bass.wav,res://audio/village-drums.wav",
  );
  assert.equal(seen["LENGTHS"], "2.000,2.000,2.000");
  for (const i of [0, 1, 2]) assert.equal(seen[`VOLUME_${i}`], "0.000000");
  assert.equal(seen["UID"], uid);
  assert.equal(seen["PLAYBACK"], "AudioStreamPlaybackSynchronized");
  const together = Number(seen["POSITION"]);
  const own = seen["OWN_POSITIONS"]!.split(",").map(Number);
  for (const position of [...own, together]) {
    assert.ok(Math.abs(position - together) < 0.01 && Math.abs(position - 1.5) < 0.05, out);
  }
  assert.ok(Number(seen["LOUDEST"]) > 0.1, out);
  assert.ok(Number(seen["WORST"]) < 0.01, `the layers are out of step: ${out}`);
});

test("a foreign file at the layers path, or two members on one stream, is refused", async () => {
  const dir = target();
  const other = '[gd_resource type="AudioStreamRandomizer" format=3]\n';
  writeFileSync(join(dir, resource), other);
  const write = (raw: object) =>
    preset.write(context(MEMBERS[1]!, 2), preset.optionsSchema.parse(raw), reader(dir));
  await assert.rejects(write({}), /is not an AudioStreamSynchronized resource/);
  assert.equal(readFileSync(join(dir, resource), "utf8"), other);
  const ogg = { format: "ogg", ogg: "game/audio/track.ogg" };
  await assert.rejects(write(ogg), /village and village-bass both resolve to game\/audio\/track/);
});

test("with format ogg the layer set lists each member's Ogg", async (t) => {
  if (GODOT === undefined) return t.skip(SKIP!);
  const dir = target();
  const options = { project: "game", format: "ogg" };
  await handOff(dir, context(MEMBERS[0]!, 0), options);
  const ogg = "game/audio/stems/village-bass.ogg";
  const want = [ogg, `${ogg}.import`, resource];
  assert.deepEqual(await handOff(dir, context(MEMBERS[1]!, 2), options), want);
});

const preparedOf = (
  dir: string,
  ctx: PresetContext,
  files: Array<{ path: string; shared?: "layer-set" }>,
) =>
  ({
    ...{ write: { spec: ctx.context["spec"], output: { mediaType: "audio/wav", fields: {} } } },
    ...{
      guard: {
        targetDir: dir,
        realTarget: realpathSync.native(dir),
        protectedDirs: [],
        commandFiles: [],
      },
    },
    ...{ presetFiles: [files], rels: [], presetContext: ctx, mediaBytes: ctx.mediaBytes },
    presets: [{ preset: { name: AUDIO_PRESET } }],
    ...{ mediaRel: ctx.context["output"]!["path" as never], mediaPath: dir },
    writes: files.map((f) => [join(dir, f.path)]),
  }) as unknown as PreparedTargetWrite;

test("in one batch a member reads the earlier ones' WAVs, and the set's resource is written last, once", async (t) => {
  if (GODOT === undefined) return t.skip(SKIP!);
  const [dir, shared, prepared] = [target(), new SharedPages(), [] as PreparedTargetWrite[]];
  const options = preset.optionsSchema.parse({ project: "game" });
  for (const [i, member] of MEMBERS.entries()) {
    const [ctx, overlay] = [context(member, i && i + 1), shared.overlay(dir)];
    const files = await preset.write(ctx, options, async (r) => overlay.get(r) ?? reader(dir)(r));
    shared.add(dir, prepared[prepared.push(preparedOf(dir, ctx, files)) - 1]!);
  }
  const writer = shareAtlasPages(prepared, [dir, dir, dir]);
  shareLayerFiles(prepared, [dir, dir, dir]);
  assert.equal(prepared.map((p) => p.writes.length).join(), "0,0,1");
  // Every member's stream is written before the resource; an earlier member's check leaves it alone.
  assert.deepEqual(writeOrder(writer), [0, 1, 2]);
  assert.deepEqual(await preset.check(context(MEMBERS[1]!, 2), options, [], reader(dir)), []);
});

test("in one batch only members of one layer set share a file marked as the set's, never a rendition", () => {
  const dir = target();
  const of = (assetId: string, root?: string, path = "s.tres", shared = true) => {
    const ctx = context({ ...MEMBERS[1]!, assetId }, root === undefined ? 0 : 2);
    if (root !== undefined) Object.assign(ctx.context["output"]!["layerSet" as never], { root });
    return preparedOf(dir, ctx, [{ path, ...(shared && { shared: "layer-set" as const }) }]);
  };
  for (const pair of [
    [of("a"), of("b")],
    [of("a", "x"), of("b", "y")],
    [of("a", "x", "audio/track.ogg"), of("b", "x", "audio/track.ogg")],
    // A member's own file at one path (a manifest) is no set resource: both keep it.
    [of("a", "x", "layout.manifest", false), of("b", "x", "layout.manifest", false)],
    [of("a", "x", "s.tres", false), of("b", "x")],
  ]) {
    shareLayerFiles(pair, [dir, dir]);
    // Neither drops the file, so the batch's collision check still refuses the second.
    assert.equal(pair.map((p) => p.writes.length).join(), "1,1");
  }
  const pair = [of("a", "x"), of("b", "x")];
  shareLayerFiles(pair, [dir, dir]);
  assert.equal(pair.map((p) => p.writes.length).join(), "0,1");
});
