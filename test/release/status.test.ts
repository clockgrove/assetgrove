import "../fixtures/env.ts";
import { approve, approveProfile, stateDir, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { cp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { encodePng } from "../../src/image/raster.ts";
import { appendHold, holdOf } from "../../src/spend.ts";
import { TURNAROUND_FORMAT } from "../../src/turnaround.ts";
import { gitTarget } from "../fixtures/git.ts";
import { cli } from "../../src/testing/index.ts";
import {
  drawSubject,
  shelterSpec,
  syntheticWorld,
  writeStyleBible,
} from "../fixtures/synthetic.ts";

const passing = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
// Its candidate 1 passes and candidate 2 fails the turnaround-cell check on an empty back cell.
const turnaroundScript = fileURLToPath(
  new URL("../fixtures/turnaround-script.ts", import.meta.url),
);
// It answers `turnaround --check-photos`'s view of each photo, and makes no sheet.
const photoViews = fileURLToPath(new URL("../fixtures/photo-view-script.ts", import.meta.url));
approve(passing, turnaroundScript, photoViews);

interface Lesson {
  runId: string;
  candidate: string;
  rejectedBy: string;
  failed: { check: string }[];
  annotations?: string[];
  fixedBy: { runId: string; candidate: string; changed: string[] } | null;
  laterRuns: string[];
}

async function project(externalBible = false) {
  const world = await syntheticWorld();
  const target = realpathSync(world.targetDir);
  const state = join(target, ".assetgrove");
  const runs = join(state, "runs");
  await mkdir(join(state, "art-direction"), { recursive: true });
  await cp(join(world.bibleDir, "refs"), join(state, "art-direction", "refs"), { recursive: true });
  const bible = join(
    externalBible ? realpathSync(world.bibleDir) : join(state, "art-direction"),
    "BIBLE.md",
  );
  await writeStyleBible(bible, world.bible);
  const profile = join(state, "profile.json");
  await writeFile(profile, JSON.stringify(world.profile));
  approveProfile(world.profile, { targetDir: target });

  const stage = async (family: string) => {
    const spec = join(world.dir, `${family}.json`);
    await writeFile(spec, JSON.stringify({ ...shelterSpec, animationFamily: family }));
    const r = await cli([
      ...["stage", "--spec", spec, "--bible", bible, "--profile", profile, "--runs", runs],
      ...["--candidates", "1", "--provider-script", passing, "--json"],
    ]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return JSON.parse(r.stdout) as { runId: string; runDir: string; previews: unknown[] };
  };
  // Each photo is a drawing shifted by `s`, named by an optional media fragment (a crop).
  const turnaround = async (shifts: number[], fragments: string[] = [], extra: string[] = []) => {
    const photos = shifts.map((s) => join(world.dir, `fern${s}.png`));
    for (const [i, s] of shifts.entries())
      await writeFile(photos[i]!, encodePng(drawSubject(80, s)));
    const named = photos.map((p, i) => (fragments[i] ? `${p}#${fragments[i]}` : p));
    const r = await cli([
      ...["turnaround", "--subject", "fern", ...named.flatMap((p) => ["--photo", p])],
      ...["--bible", bible, "--profile", profile, "--runs", runs],
      ...(extra.length > 0 ? extra : ["--candidates", "2"]),
      ...["--provider-script", extra.length > 0 ? photoViews : turnaroundScript, "--json"],
    ]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return JSON.parse(r.stdout) as { runId: string; runDir: string };
  };
  const status = async () => {
    const r = await cli(["status", "--target", target, "--json"]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return JSON.parse(r.stdout);
  };
  const lesson = (fields: { lessons: Lesson[] }, runId: string, candidate: string) =>
    fields.lessons.find((l) => l.runId === runId && l.candidate === candidate)!;
  return { world, runs, stage, turnaround, status, lesson };
}

test("status names two turnaround runs, the check that rejected a candidate and the picked run that fixed it", async () => {
  const { turnaround, status, lesson } = await project();
  const first = await turnaround([3, -3]);
  const second = await turnaround([3, 5]);

  const before = await status();
  assert.deepEqual(
    before.openRuns.map((r: { runId: string; staged: string[]; next: string }) => [
      r.runId,
      r.staged,
      r.next,
    ]),
    [
      [first.runId, ["c1"], "pick"],
      [second.runId, ["c1"], "pick"],
    ],
  );
  const unfixed = lesson(before, first.runId, "c2");
  assert.equal(unfixed.rejectedBy, "qa");
  assert.deepEqual(
    unfixed.failed.map((f) => f.check),
    ["turnaround-cell"],
  );
  // A later run nobody picked is a fact, not a fix.
  assert.equal(unfixed.fixedBy, null);
  assert.deepEqual(unfixed.laterRuns, [second.runId]);

  writeSettings({ delegation: { by: "dev:example", scopes: ["pick"] } });
  const picked = await cli(["pick", "--run", second.runDir, "--candidate", "c1", "--json"]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);

  const after = await status();
  const fixed = lesson(after, first.runId, "c2");
  assert.deepEqual(fixed.fixedBy, {
    runId: second.runId,
    candidate: "c1",
    changed: ["photos.1.sha256"],
  });
  assert.deepEqual(fixed.laterRuns, []);
  const fern = after.subjects.find((s: { subject: string }) => s.subject === "fern");
  assert.notEqual(fern.look, null);
  assert.deepEqual(after.openRuns, []);
});

test("status names a crop of the same photo as what a picked turnaround changed", async () => {
  const { turnaround, status, lesson } = await project();
  const first = await turnaround([3, -3], ["xywh=0,0,80,80"]);
  const second = await turnaround([3, -3], ["xywh=0,0,78,78"]);
  writeSettings({ delegation: { by: "dev:example", scopes: ["pick"] } });
  const picked = await cli(["pick", "--run", second.runDir, "--candidate", "c1", "--json"]);
  assert.equal(picked.code, 0, picked.stdout + picked.stderr);

  const fixed = lesson(await status(), first.runId, "c2");
  assert.deepEqual(fixed.fixedBy, {
    runId: second.runId,
    candidate: "c1",
    changed: ["photos.0.region"],
  });
});

test("status reads a command's run record and reports malformed records under problems", async () => {
  const { runs, turnaround, status } = await project();
  const checked = await turnaround([3, -3], [], ["--check-photos"]);
  const empty = join(runs, "r-0000000000000001");
  await mkdir(empty);
  await writeFile(join(empty, "run.json"), "{}");
  const bare = join(runs, "r-0000000000000002");
  await mkdir(bare);
  await writeFile(join(bare, "request.json"), "{}");
  await writeFile(join(bare, "turnaround.json"), JSON.stringify({ format: TURNAROUND_FORMAT }));
  const staged = await turnaround([3, 5]);
  await writeFile(join(staged.runDir, "reviews"), "not a directory");

  const fields = await status();
  assert.deepEqual(
    fields.problems.map((p: { file: string }) => p.file).sort(),
    [join(empty, "run.json"), join(bare, "turnaround.json"), join(staged.runDir, "reviews")].sort(),
  );
  assert.ok(!fields.openRuns.some((r: { runId: string }) => r.runId === checked.runId));
  assert.ok(fields.openRuns.some((r: { runId: string }) => r.runId === staged.runId));
  assert.ok(!fields.lessons.some((l: Lesson) => l.runId === checked.runId));
});

test("status lists stage previews until a pick into another folder names its destination", async () => {
  writeSettings({ delegation: { by: "dev:example", scopes: ["pick"] } });
  const { world, stage, status } = await project();
  const target = gitTarget(realpathSync(world.dir));
  approveProfile(world.profile, { targetDir: target });
  const { runDir, runId, previews } = await stage("idle");
  assert.ok(previews.length > 0);
  assert.deepEqual((await status()).openRuns[0].previews, previews);
  const pick = await cli([
    ...["pick", "--run", runDir, "--candidate", "c1"],
    ...["--target", target, "--json"],
  ]);
  assert.equal(pick.code, 0, pick.stdout);
  const after = await status();
  assert.deepEqual(after.openRuns, []);
  assert.deepEqual(after.pickedRuns, [{ runId, candidate: "c1", target }]);
});

test("status recommends changing the spec for QA exhaustion and resuming provider failures", async () => {
  const { runs, status } = await project();
  for (const exitCode of [4, 5]) {
    const dir = join(runs, String(exitCode));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "request.json"), "{}");
    await writeFile(
      join(dir, "state.json"),
      JSON.stringify({ status: "failed", command: "stage", exitCode }),
    );
  }
  const { openRuns } = await status();
  assert.deepEqual(
    openRuns.map((r: { runId: string; next: string }) => [r.runId, r.next]),
    [
      ["4", "resume"],
      ["5", "change-spec"],
    ],
  );
});

test("status reports a turnaround picked beside an external bible", async () => {
  const { world, turnaround, status } = await project(true);
  const target = realpathSync(world.bibleDir);
  const { runDir, runId } = await turnaround([3, -3]);
  writeSettings({ delegation: { by: "dev:example", scopes: ["pick"] } });
  const pick = await cli(["pick", "--run", runDir, "--candidate", "c1", "--json"]);
  assert.equal(pick.code, 0, pick.stdout);
  const { openRuns, pickedRuns } = await status();
  assert.deepEqual(openRuns, []);
  assert.deepEqual(pickedRuns, [{ runId, candidate: "c1", target }]);
});

test("status omits linked and escaping previews while keeping regular run files", async () => {
  const { runs, stage, status } = await project();
  const { runDir, previews } = await stage("idle");
  await writeFile(join(runs, "other.usdz"), "model");
  await symlink(runs, join(runDir, "link"), "junction");
  const path = join(runDir, "run.json");
  const run = JSON.parse(await readFile(path, "utf8"));
  run.candidates[0].artifacts = ["link/other.usdz", "../other.usdz"];
  await writeFile(path, JSON.stringify(run));
  assert.deepEqual((await status()).openRuns[0].previews, previews);
});

// Last: the spend hold it opens refuses every later paid run in this file's state directory.
test("status reports a person's rejection, unreadable records and open holds, and names no fix another family made", async () => {
  const { runs, stage, status, lesson } = await project();
  const walk = await stage("walk");
  const reason = "the cloak reads too dark";
  const reviewed = await cli([
    ...["review", walk.runDir, "--candidate", "c1", "--reject", reason, "--json"],
  ]);
  assert.equal(reviewed.code, 0, reviewed.stdout + reviewed.stderr);
  const idle = await stage("idle");
  const brokenReview = join(idle.runDir, "reviews", "c9.review.json");
  await mkdir(join(idle.runDir, "reviews"), { recursive: true });
  await writeFile(brokenReview, "{");
  const brokenRun = join(runs, "r-0000000000000000");
  await mkdir(brokenRun);
  await writeFile(join(brokenRun, "request.json"), "{}");
  await writeFile(join(brokenRun, "run.json"), "not json");
  const hold = appendHold(
    stateDir,
    holdOf({
      reason: "reconcile-gap",
      provider: "scripted",
      runId: walk.runId,
      ledgerUsd: 1,
      providerUsd: 2,
      marginUsd: 0.01,
      caps: { runUsd: 5, limits: { dailyUsd: 10, workItemUsd: 10 } },
    }),
  );

  const fields = await status();
  const refused = lesson(fields, walk.runId, "c1");
  assert.equal(refused.rejectedBy, "review");
  assert.equal(refused.annotations!.length, 1);
  assert.ok(fields.sharedText.some((t: { text: string }) => t.text === reason));
  assert.equal(refused.fixedBy, null);
  assert.deepEqual(refused.laterRuns, []);
  assert.deepEqual(
    fields.openRuns.map((r: { runId: string; next: string }) => [r.runId, r.next]),
    [[idle.runId, "pick"]],
  );
  assert.deepEqual(
    fields.problems.map((p: { file: string }) => p.file).sort(),
    [join(brokenRun, "run.json"), brokenReview].sort(),
  );

  const spend = await cli(["spend", "status", "--json"]);
  const listed = JSON.parse(spend.stdout).holds;
  assert.deepEqual(fields.holds, listed);
  assert.equal(fields.holds[0].id, hold.id);
  assert.equal(fields.holds[0].acknowledged, false);
  assert.ok(fields.holds[0].next.includes(hold.id));
  assert.equal(fields.today.spentUsd, JSON.parse(spend.stdout).today.spentUsd);
});
