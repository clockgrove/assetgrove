/**
 * `request_change` on an audio asset: a `t=<start>,<end> : <note>` region regenerates the
 * asset from its brief with the note, on the scripted audio provider in a temporary Git repository.
 * The annotation carries the media-fragment time selector, a pick of the new candidate appends
 * version 2 with `answers`, and a box region or a span past the duration is refused (exit 2).
 */
import "../fixtures/env.ts";
import { approve, useAttended } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { parseReview } from "../../src/library/review.ts";
import { parseRegion } from "../../src/regions.ts";
import {
  AUDIO_SCRIPT,
  audioProject,
  cleanAudioProjects,
  cli,
  confirm,
  doc,
  pickAudio,
  pickedAudio,
} from "../fixtures/audio-cli.ts";
import type { AudioProject } from "../fixtures/audio-cli.ts";

after(cleanAudioProjects);

const STING = {
  kind: "music",
  assetId: "sting",
  brief: "a bright discovery sting",
  form: "cue",
  durationS: 1,
};

async function pickedSting(): Promise<AudioProject> {
  useAttended();
  const p = await audioProject();
  const { staged } = await pickedAudio(p, STING);
  // A recorded run from before preflight could contain obsolete fields.
  const path = join(staged["runDir"], "run.json");
  const historical = JSON.parse(await readFile(path, "utf8"));
  historical.spec.notes = "legacy";
  await writeFile(path, JSON.stringify(historical));
  return p;
}

function change(p: AudioProject, region: string, bible = true): string[] {
  return [
    ...["request-change", join(p.target, "assets", "sting.md"), "--region", region],
    ...(bible ? ["--bible", p.bible] : []),
    ...["--runs", p.runs, "--provider-script", AUDIO_SCRIPT, "--candidates", "1", "--json"],
  ];
}

test("request_change on an audio asset regenerates from the brief with the note, and its pick answers it", async (t) => {
  const p = await pickedSting();
  await t.test("refuses a box region and a span past the duration", async () => {
    const box = await cli(change(p, "0,0,10,10 : brighter"), p.target);
    assert.equal(box.code, 2, box.stdout + box.stderr);
    assert.match(box.stdout + box.stderr, /t=<start>,<end>/);
    const past = await cli(change(p, "t=0,5 : longer"), p.target);
    assert.equal(past.code, 2, past.stdout + past.stderr);
    assert.match(past.stdout + past.stderr, /outside/);
  });

  await t.test("with no style bible asks for --bible", async () => {
    const asked = await cli(change(p, "t=0.2,0.6 : softer", false), p.target);
    assert.equal(asked.code, 2, asked.stdout + asked.stderr);
    assert.match(asked.stdout, /--bible/);
  });

  const args = change(p, "t=0.2,0.6 : softer attack");
  const asked = await cli(args, p.target);
  assert.equal(asked.code, 8, asked.stdout + asked.stderr);
  await confirm(doc(asked)["error"].confirmation.id as string);
  const done = await cli(args, p.target);
  assert.equal(done.code, 0, done.stdout + done.stderr);
  const result = doc(done);
  assert.equal(result["job"], "audio-round");
  assert.equal(result["compareSheet"], undefined);
  assert.ok(result["contactSheet"]);
  assert.equal(result["candidates"].length, 1);

  const run = JSON.parse(await readFile(join(result["runDir"], "run.json"), "utf8")) as {
    promptPolicy: { probability: number };
    candidates: Array<{ provenance: { prompt: string; promptPolicy: unknown } }>;
  };
  const provenance = run.candidates[0]!.provenance;
  assert.equal(run.promptPolicy.probability, 0);
  assert.deepEqual(provenance.promptPolicy, run.promptPolicy);
  assert.match(provenance.prompt, /a bright discovery sting/);
  assert.match(provenance.prompt, /From 0\.2 s to 0\.6 s: softer attack/);

  const review = join(p.target, "assets", "sting.review.json");
  const before = parseReview(await readFile(review, "utf8"), review);
  const editing = before.annotations.filter((a) => a.motivation === "editing");
  assert.equal(editing.length, 1);
  const target = editing[0]!.target as { selector: Record<string, unknown> };
  assert.deepEqual(target.selector, {
    type: "FragmentSelector",
    conformsTo: "http://www.w3.org/TR/media-frags/",
    value: "t=0.2,0.6",
  });

  await pickAudio(p, result["runDir"] as string);
  const after = parseReview(await readFile(review, "utf8"), review);
  assert.equal(after.versions.length, 2);
  assert.deepEqual(
    after.versions[1]!.answers,
    editing.map((a) => a.id),
  );
});

test("parseRegion reads a time region and refuses a malformed one", () => {
  const region = parseRegion("t=0.5,1.25 : softer");
  assert.deepEqual(region.shape, { kind: "time", start: 0.5, end: 1.25 });
  assert.equal(region.note, "softer");
  assert.deepEqual(parseRegion("t=npt:0,2 : x").shape, { kind: "time", start: 0, end: 2 });
  for (const bad of [
    "t=1,1 : x",
    "t=2,1 : x",
    "t=a,2 : x",
    "t=1 : x",
    "t=-1,2 : x",
    "t=0,1 frame 2 : x",
    "t=0,1 view 2 : x",
    "t=0,1 ref a.png : x",
    "t=0,1",
  ])
    assert.throws(() => parseRegion(bad), /malformed region/, bad);
});

async function musicRound(p: AudioProject, mode: "short" | "mixed" | "failure", round: number) {
  const args = change(p, "t=0.2,0.6 : softer attack");
  args.push("--round", String(round));
  const script = join(p.dir, `music-${mode}.mjs`);
  const provider = new URL("../fixtures/audio-script.ts", import.meta.url).href;
  await writeFile(
    script,
    `
    import base from ${JSON.stringify(provider)};
    export default { ...base, audio(request, index) {
      if ("${mode}" === "failure") throw new Error("music unavailable");
      const durationS = "${mode}" === "mixed" && index > 0 ? 1 : 0.3;
      return base.audio({ ...request, durationS }, index);
    }};
  `,
  );
  approve(script);
  args[args.indexOf(AUDIO_SCRIPT)] = script;
  args[args.indexOf("--candidates") + 1] = "2";
  const asked = await cli(args, p.target);
  assert.equal(asked.code, 8, asked.stdout + asked.stderr);
  await confirm(doc(asked)["error"].confirmation.id);
  const done = await cli(args, p.target);
  return { code: done.code, result: doc(done) };
}

test("music change rounds distinguish rejected candidates from provider failures", async (t) => {
  const p = await pickedSting();
  await t.test("short music round names the duration check and lists both rejections", async () => {
    const { code, result } = await musicRound(p, "short", 1);
    assert.equal(code, 5, JSON.stringify(result["error"]));
    assert.equal(result["error"].code, "qa_found_nothing");
    assert.ok(result["error"].message.includes("audio:duration"));
    const run = JSON.parse(await readFile(join(result["runDir"], "run.json"), "utf8"));
    assert.deepEqual(result["rejections"], run.rejections);
    assert.equal(result["rejections"].length, 2);
    for (const rejection of result["rejections"])
      assert.ok(
        rejection.reasons.some(
          (r: { check: string; passed: boolean }) => r.check === "audio:duration" && !r.passed,
        ),
      );
  });

  await t.test("music provider failure retains the provider message", async () => {
    const { code, result } = await musicRound(p, "failure", 2);
    assert.equal(code, 4, JSON.stringify(result["error"]));
    assert.equal(result["error"].code, "provider_error");
    assert.ok(result["error"].message.includes("music unavailable"));
  });

  await t.test("mixed music round keeps its passing candidate", async () => {
    const { code, result } = await musicRound(p, "mixed", 3);
    assert.equal(code, 0, JSON.stringify(result["error"]));
    assert.equal(result["candidates"].length, 1);
  });
});
