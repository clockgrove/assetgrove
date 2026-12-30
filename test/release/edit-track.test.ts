import { sampleRate } from "../fixtures/long-tone.ts";
import "../fixtures/env.ts";
import { approve, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { parseCard } from "../../src/library/card.ts";
import { AUDIO_OPERATION, OPERATION_SENDS } from "../../src/routes.ts";
import { requestChangeCommand } from "../../src/commands/request-change.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { loadSettings } from "../../src/settings.ts";
import { audioProject, cleanAudioProjects, cli, confirm, doc } from "../fixtures/audio-cli.ts";
import { markLocal } from "../fixtures/local-mark.ts";
import { person } from "../fixtures/audio-cli.ts";
import { inProject } from "../fixtures/request-change.ts";
import { toneWav } from "../fixtures/wav.ts";
import type { AudioProject, CliResult } from "../fixtures/audio-cli.ts";

after(cleanAudioProjects);

// A scripted Lyria that logs each paid call and answers with a tone 0.3 s longer than asked.
const SCRIPT = `import { appendFileSync } from "node:fs";
const sampleRate = ${sampleRate};
import { toneWav } from "${new URL("../fixtures/wav.ts", import.meta.url).href}";
export default {
  paid: true,
  image() { throw new Error("no image call"); },
  vision() { throw new Error("no vision call"); },
  audio(request) {
    appendFileSync(import.meta.dirname + "/calls.log", request.prompt + "\\n");
    const length = Math.round((request.durationS + 0.3) * sampleRate);
    return { audio: { mediaType: "audio/wav", bytes: toneWav({sampleRate, channels: 2, length }) }, costUsd: 0.1 };
  },
};
`;

/** Runs a paid command, confirming its spend once when asked. */
async function paid(args: string[], cwd?: string): Promise<CliResult> {
  const result = await cli(args, cwd);
  if (result.code !== 8) return result;
  await confirm(doc(result)["error"].confirmation.id as string);
  return cli(args, cwd);
}

const calls = async (p: AudioProject) =>
  (await readFile(join(p.dir, "calls.log"), "utf8").catch(() => "")).split("\n").filter(Boolean);

test("edit-track stages one edit of a picked track, pick records the parent's hash and edit, and a resumed run pays nothing again", async () => {
  writeSettings({ roles: { audio: { provider: "scripted", model: "google/lyria-4" } } });
  useAttended();
  const p = await audioProject({ sampleRate });
  const script = join(p.dir, "script.ts");
  await writeFile(script, SCRIPT);
  approve(script);
  const common = ["--bible", p.bible, "--profile", p.profilePath, "--runs", p.runs];
  const provider = ["--provider-script", script, "--json"];
  const pick = (runDir: string) =>
    paid(["pick", "--run", runDir, "--candidate", "c1", "--target", p.target, "--json"], p.target);

  const spec = await p.spec({
    kind: "music",
    assetId: "theme",
    brief: "a calm theme",
    form: "track",
    durationS: 45,
  });
  const staged = await paid(["stage", "--spec", spec, ...common, "--candidates", "1", ...provider]);
  assert.equal(staged.code, 0, staged.stdout + staged.stderr);
  assert.equal((await pick(doc(staged)["runDir"])).code, 0);
  const cardOf = async (id: string) =>
    parseCard(await readFile(join(p.target, "assets", `${id}.md`), "utf8"), "c.md").data;
  const parentHash = ((await cardOf("theme"))["lock"] as { sha256: string }).sha256;
  const parentRun = JSON.parse(await readFile(join(doc(staged)["runDir"], "run.json"), "utf8"));
  const parentFrames = parentRun.candidates[0].fields.audio.frames as number;

  const track = join(p.target, "assets", "theme.wav");
  // A new track guided by the picked master records it by hash on its card.
  const guide = {
    kind: "music",
    assetId: "battle",
    brief: "a fight",
    form: "track",
    durationS: 45,
  };
  const guided = await p.spec({ ...guide, reference: track, referenceInstrumental: true });
  const ref = await paid(["stage", "--spec", guided, ...common, "--candidates", "1", ...provider]);
  assert.equal((await pick(doc(ref)["runDir"])).code, 0, ref.stdout);
  assert.deepEqual((await cardOf("battle"))["reference"], { sha256: parentHash });
  // No edit, two edits, a repeated edit flag, a --with alone, a window past the parent's end.
  for (const edits of [
    [],
    ["--extend", "10", "--remove-stem", "drums"],
    ["--remove-stem", "drums", "--remove-stem", "piano"],
    ["--with", "piano"],
    ["--regenerate", "1:30-1:50"],
  ]) {
    const refused = await cli(["edit-track", "--track", track, ...edits, ...common, ...provider]);
    assert.deepEqual(
      [refused.code, doc(refused)["error"].code],
      [2, "invalid_input"],
      refused.stdout,
    );
  }
  assert.equal((await calls(p)).length, 2);

  const swap = ["--swap-stem", "drums", "--with", "congas"];
  const args = ["edit-track", "--track", track, ...swap, ...common, ...provider];
  const before = (await calls(p)).length;
  const edited = await paid(args);
  assert.equal(edited.code, 0, edited.stdout + edited.stderr);
  const runDir = doc(edited)["runDir"] as string;
  const run = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
  const edit = { parent: parentHash, op: "swap-stem", stem: "drums", with: "congas" };
  assert.equal(run.candidates[0].fields.audio.frames, parentFrames);
  assert.deepEqual(run.candidates[0].fields.audio.edit, edit);
  assert.equal((await calls(p)).length, before + 1);
  const journal = await Promise.all(
    (await readdir(join(runDir, "calls")))
      .filter((n) => n.endsWith(".json"))
      .map((n) => readFile(join(runDir, "calls", n), "utf8")),
  );
  const call = journal.map((t) => JSON.parse(t).record).find((r) => r?.edit !== undefined);
  assert.deepEqual([call.edit, call.inputAudio[0].sha256], [edit, parentHash]);

  // A run killed after its paid call (no finished state, no record) resumes from its journal.
  await rm(join(runDir, "state.json"));
  await rm(join(runDir, "run.json"));
  const resumed = await paid(args);
  assert.equal(resumed.code, 0, resumed.stdout + resumed.stderr);
  assert.equal((await calls(p)).length, before + 1);
  assert.equal(doc(resumed)["runDir"], runDir, resumed.stdout);

  const picked = await pick(runDir);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);
  assert.deepEqual((await cardOf("theme-swap-stem-drums"))["edit"], edit);

  // library check accepts both cards as written, and rebuild keeps their edit and reference.
  const library = (verb: string) =>
    cli(["library", verb, "--target", p.target, "--profile", p.profilePath, "--json"]);
  const checked = await library("check");
  assert.doesNotMatch(checked.stdout, /machine_field_mismatch/, checked.stdout);
  const rebuilt = await library("rebuild");
  assert.equal(rebuilt.code, 0, rebuilt.stdout + rebuilt.stderr);
  assert.deepEqual((await cardOf("theme-swap-stem-drums"))["edit"], edit);
  assert.deepEqual((await cardOf("battle"))["reference"], { sha256: parentHash });

  // A confirmed request_change on the edit whose parent and card are replaced before the run.
  const card = join(p.target, "assets", "theme.md");
  const replaced = toneWav({ sampleRate, channels: 2, length: sampleRate * 46 });
  const newHash = createHash("sha256").update(replaced).digest("hex");
  const confirmThenSwap = async () => {
    await writeFile(track, replaced);
    await writeFile(card, (await readFile(card, "utf8")).replace(parentHash, newHash));
    return true;
  };
  const address = join(p.target, "assets", "theme-swap-stem-drums.md");
  const region = ["t=1,2 : softer congas"];
  const changeArgs = { address, region, bible: p.bible, runs: p.runs, providerScript: script };
  const changed = await inProject(p.target, () =>
    runCommand(
      requestChangeCommand,
      { ...changeArgs, candidates: 1 },
      { settings: loadSettings(), log: () => {}, prompt: { ...person, confirm: confirmThenSwap } },
    ),
  );
  assert.equal(changed.error?.code, "plan_changed", changed.error?.message);
  assert.equal((await calls(p)).length, before + 1);

  // A track marked local guides no call and is edited by none.
  await markLocal(p.target, track);
  for (const request of [
    ["stage", "--spec", guided, ...common, "--candidates", "1", ...provider],
    args,
    [
      ...["request-change", join(p.target, "assets", "battle.md"), "--region", "t=1,2 : softer"],
      ...["--bible", p.bible, "--runs", p.runs, "--candidates", "1", ...provider],
    ],
  ]) {
    const refused = await cli(request, p.target);
    assert.equal(refused.code, 2, refused.stdout + refused.stderr);
    assert.equal(doc(refused)["error"].localImages.length, 1);
  }
  assert.equal((await calls(p)).length, before + 1);
});

test("edit and reference are person fields on a card of another kind, and audio calls declare library audio", () => {
  const card = (kind: string) =>
    `---\ntype: Game Asset\nformat: assetgrove-card/1\ntitle: t\nresource: t.png\nkind: ${kind}\nreference: sketch.png\nedit: revised\n---\n`;
  assert.equal(parseCard(card("still"), "t.md").data["reference"], "sketch.png");
  assert.throws(() => parseCard(card("music"), "t.md"), /reference/);
  assert.deepEqual(OPERATION_SENDS[AUDIO_OPERATION], ["library"]);
});
