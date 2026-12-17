/**
 * The `godot:audio` preset's layer sets with a real Godot (issue #1116): a root music track and a
 * stem edit of it, equal in frames, are handed off, and the stem's hand-off builds one
 * `AudioStreamSynchronized`. A headless Godot then loads it and mixes it through its own
 * `AudioStreamPlaybackSynchronized`: the mix must equal the sum of what each member's own playback
 * mixes over the same frames, which only holds when the members play in step. Needs Godot 4.7.2 on
 * PATH; without it the test skips with the reason.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { after, test } from "node:test";
import type { PresetContext, ToolResult, ToolRunOptions } from "@clockgrove/assetgrove/extension";
import { extensionContext, sampleProfile, sampleWav } from "@clockgrove/assetgrove/testing";
import { AUDIO_PRESET, audioPreset } from "../src/audio.ts";
import { findGodot } from "./helpers/godot.ts";

const { godot: GODOT, skip: SKIP } = findGodot();
const RATE = 44100;
const FRAMES = 2 * RATE;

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
  const ran = spawnSync(GODOT!, run.args, {
    cwd: scratch,
    encoding: "utf8",
    timeout: run.timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  const files = walk(scratch)
    .map((path) => ({ path, content: new Uint8Array(readFileSync(join(scratch, path))) }))
    .filter((f) => !given.get(f.path)?.equals(f.content));
  rmSync(scratch, { recursive: true, force: true });
  return {
    exitCode: ran.status ?? 1,
    stdout: ran.stdout ?? "",
    stderr: ran.stderr ?? "",
    files,
    step: { kind: "tool", tool, hash: "0".repeat(64), method: "settings" },
  };
}

const reader = (dir: string) => async (path: string) => {
  try {
    return new Uint8Array(readFileSync(join(dir, path)));
  } catch {
    return undefined;
  }
};

const MEMBERS = [
  { assetId: "village", path: "game/audio/village.wav", hz: 220 },
  { assetId: "village-drums", path: "game/audio/village-drums.wav", hz: 330 },
];

/** A music hand-off of a member; the stem edit carries the layer set core adds to its audio facts. */
function context(member: (typeof MEMBERS)[number], layered: boolean): PresetContext {
  return {
    profile: sampleProfile(),
    context: {
      spec: {
        kind: "music",
        assetId: member.assetId,
        brief: "a calm village theme",
        form: "track",
      },
      output: {
        path: member.path,
        mediaType: "audio/wav",
        extension: "wav",
        audio: {
          kind: "music",
          sampleRate: RATE,
          channels: 2,
          frames: FRAMES,
          durationS: 2,
          ...(layered && {
            layerSet: {
              root: "village",
              members: MEMBERS.map((m) => ({ assetId: m.assetId, path: m.path, frames: FRAMES })),
            },
          }),
        },
      },
      provenance: {},
    },
    manifestRel: member.path.replace(/\.wav$/, ".json"),
    mediaBytes: sampleWav({ frames: FRAMES, channels: 2, hz: member.hz }),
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
\tprint("WORST %f" % worst)
\tprint("LOUDEST %f" % loudest)
\tquit()
`;

test("a layer set is one AudioStreamSynchronized whose members play in step", async (t) => {
  if (GODOT === undefined) return t.skip(SKIP!);
  const dir = realpathSync(mkdtempSync(join(stage, "target-")));
  mkdirSync(join(dir, "game"));
  writeFileSync(
    join(dir, "game", "project.godot"),
    'config_version=5\n\n[application]\n\nconfig/name="fixture"\n\n[editor]\n\nimport/use_multiple_threads=false\n',
  );
  const options = { project: "game" };
  assert.deepEqual(await handOff(dir, context(MEMBERS[0]!, false), options), []);
  const resource = "game/audio/village.layers.tres";
  assert.deepEqual(await handOff(dir, context(MEMBERS[1]!, true), options), [resource]);
  const uid = /^\[gd_resource [^\]]*uid="([^"]+)"/m.exec(readFileSync(join(dir, resource), "utf8"));
  assert.ok(uid?.[1]);
  // Handing the root off again with the set keeps the resource's UID.
  assert.deepEqual(await handOff(dir, context(MEMBERS[0]!, true), options), [resource]);
  assert.ok(readFileSync(join(dir, resource), "utf8").includes(`uid="${uid[1]}"`));
  assert.ok(!walk(dir).some((path) => path.endsWith(".wav.import")));

  const project = join(dir, "game");
  const godot = (...args: string[]) =>
    spawnSync(GODOT, ["--headless", "--path", project, ...args], {
      encoding: "utf8",
      timeout: 300_000,
      maxBuffer: 64 * 1024 * 1024,
    });
  const imported = godot("--import");
  assert.doesNotMatch(imported.stdout + imported.stderr, /ERROR/);
  const script = join(stage, "layers.gd");
  writeFileSync(script, SCRIPT);
  const run = godot("--script", script);
  const out = run.stdout + run.stderr;
  assert.doesNotMatch(out, /ERROR/, out);
  const seen = Object.fromEntries(
    [...out.matchAll(/^([A-Z_0-9]+) (.*)$/gm)].map((m) => [m[1]!, m[2]!]),
  );
  assert.equal(seen["CLASS"], "AudioStreamSynchronized");
  assert.equal(seen["COUNT"], "2");
  assert.equal(seen["PATHS"], "res://audio/village.wav,res://audio/village-drums.wav");
  assert.equal(seen["LENGTHS"], "2.000,2.000");
  assert.equal(seen["VOLUME_0"], "0.000000");
  assert.equal(seen["VOLUME_1"], "0.000000");
  assert.equal(seen["UID"], uid[1]);
  assert.equal(seen["PLAYBACK"], "AudioStreamPlaybackSynchronized");
  assert.ok(Math.abs(Number(seen["POSITION"]) - 1.5) < 0.05, out);
  assert.ok(Number(seen["LOUDEST"]) > 0.1, out);
  assert.ok(Number(seen["WORST"]) < 0.01, `the layers are out of step: ${out}`);
});
