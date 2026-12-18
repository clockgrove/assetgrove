import "../fixtures/env.ts";
import { approve, approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { encodePng } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/index.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import {
  drawSubject,
  shelterSpec,
  syntheticWorld,
  writeStyleBible,
} from "../fixtures/synthetic.ts";

const passing = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
const turnaroundScript = fileURLToPath(
  new URL("../fixtures/turnaround-script.ts", import.meta.url),
);
approve(passing);
approve(turnaroundScript);

async function project() {
  const world = await syntheticWorld();
  const target = realpathSync(world.targetDir);
  const state = join(target, ".assetgrove");
  const runs = join(state, "runs");
  await mkdir(join(state, "art-direction"), { recursive: true });
  await cp(join(world.bibleDir, "refs"), join(state, "art-direction", "refs"), { recursive: true });
  const bible = join(state, "art-direction", "BIBLE.md");
  await writeStyleBible(bible, world.bible);
  const profile = join(state, "profile.json");
  await writeFile(profile, JSON.stringify(world.profile));
  approveProfile(world.profile, { targetDir: target });

  const stage = async (
    description: string,
    script: string,
    family = shelterSpec.animationFamily,
  ) => {
    const spec = join(world.dir, `${description}.json`);
    await writeFile(
      spec,
      JSON.stringify({
        ...shelterSpec,
        animationFamily: family,
        fields: { ...shelterSpec.fields, description },
      }),
    );
    const base = ["--spec", spec, "--bible", bible, "--profile", profile, "--runs", runs];
    return cli(["stage", ...base, "--candidates", "1", "--provider-script", script, "--json"]);
  };
  const status = async () => {
    const r = await cli(["status", "--target", target, "--json"]);
    assert.equal(r.code, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  return { world, target, runs, bible, profile, stage, status };
}

// Shipped stability entries leave sprite-strip QA with no deterministic failure to provoke, so a
// run records its only candidate as rejected, in the shape the loop writes.
async function rejectOnly(runDir: string) {
  const record = join(runDir, "run.json");
  const saved = JSON.parse(await readFile(record, "utf8"));
  const [candidate] = saved.candidates;
  saved.candidates = [];
  saved.rejections = [
    {
      ...candidate,
      candidate: 1,
      reasons: [
        { check: "palette", passed: false, reason: "2 colours outside", source: "deterministic" },
      ],
    },
  ];
  await writeFile(record, JSON.stringify(saved));
}

test("status names two runs of one subject and the rejection the second fixed", async () => {
  const { target, stage, status } = await project();
  const first = await stage("first", passing);
  const second = await stage("second", passing);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(second.code, 0, second.stderr);
  const firstRun = JSON.parse(first.stdout);
  await rejectOnly(firstRun.runDir);
  const secondRun = JSON.parse(second.stdout);

  const fields = await status();
  assert.deepEqual(
    fields.openRuns.map((r: { runId: string }) => r.runId),
    [secondRun.runId],
  );
  assert.deepEqual(fields.openRuns[0].staged, ["c1"]);
  assert.equal(fields.lessons.length, 1, first.stdout);
  const [lesson] = fields.lessons;
  assert.equal(lesson.runId, firstRun.runId);
  assert.equal(lesson.candidate, "c1");
  assert.equal(lesson.rejectedBy, "qa");
  assert.ok(lesson.failed.length > 0);
  assert.deepEqual(lesson.fixedBy.runId, secondRun.runId);
  assert.ok(lesson.fixedBy.changed.includes("fields.description"));

  const client = new Client({ name: "assetgrove-status-test", version: "0.0.0" });
  try {
    await connectMcp(client);
    const tool = await client.callTool({ name: "status", arguments: { target } });
    const content = tool.structuredContent as Record<string, unknown>;
    assert.deepEqual(content["lessons"], fields.lessons);
    assert.deepEqual(content["openRuns"], fields.openRuns);
  } finally {
    await client.close();
  }
});

test("status reads a turnaround and a person's rejection, and names no fix another asset made", async () => {
  const { world, runs, bible, profile, stage, status } = await project();
  // A rejected shelter strip, then an idle strip of the same character: the idle is no fix.
  const walk = await stage("walk", passing);
  const idle = await stage("idle", passing, "idle");
  assert.equal(walk.code, 0, walk.stderr);
  assert.equal(idle.code, 0, idle.stderr);
  const walkRun = JSON.parse(walk.stdout);
  const idleRun = JSON.parse(idle.stdout);
  await rejectOnly(walkRun.runDir);
  const before = await status();
  assert.deepEqual(before.lessons[0].runId, walkRun.runId);
  assert.equal(before.lessons[0].fixedBy, null);
  // A person rejects the idle strip's only candidate.
  const reason = "the cloak reads too dark";
  const reviewed = await cli([
    "review",
    idleRun.runDir,
    "--candidate",
    "c1",
    "--reject",
    reason,
    "--json",
  ]);
  assert.equal(reviewed.code, 0, reviewed.stdout + reviewed.stderr);
  // A real turnaround: its scripted c1 passes and c2 fails on an empty back cell.
  const photos = [0, 1].map((i) => join(world.dir, `fern-${i}.png`));
  await writeFile(photos[0]!, encodePng(drawSubject(80, 3)));
  await writeFile(photos[1]!, encodePng(drawSubject(80, -3)));
  const sheet = await cli([
    ...["turnaround", "--subject", "fern", "--photo", photos[0]!, "--photo", photos[1]!],
    ...["--bible", bible, "--profile", profile, "--runs", runs, "--candidates", "2"],
    ...["--provider-script", turnaroundScript, "--json"],
  ]);
  assert.equal(sheet.code, 0, sheet.stdout + sheet.stderr);
  const sheetRun = JSON.parse(sheet.stdout);

  const fields = await status();
  const lesson = (runId: string, candidate: string) =>
    fields.lessons.find(
      (l: { runId: string; candidate: string }) => l.runId === runId && l.candidate === candidate,
    );
  const refused = lesson(idleRun.runId, "c1");
  assert.equal(refused.rejectedBy, "review");
  assert.equal(refused.annotations.length, 1);
  assert.ok(fields.sharedText.some((t: { text: string }) => t.text === reason));
  const back = lesson(sheetRun.runId, "c2");
  assert.equal(back.rejectedBy, "qa");
  assert.ok(back.failed.some((f: { reason: string }) => /back cell is empty/.test(f.reason)));
  assert.deepEqual(
    fields.openRuns.map((r: { runId: string; staged: string[] }) => [r.runId, r.staged]),
    [[sheetRun.runId, ["c1"]]],
  );
});
