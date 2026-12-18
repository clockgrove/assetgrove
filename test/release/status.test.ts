import "../fixtures/env.ts";
import { approve, approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { cli } from "../../src/testing/index.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

const passing = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
approve(passing);

test("status names two runs of one subject and the rejection the second fixed", async () => {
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

  const stage = async (description: string, script: string) => {
    const spec = join(world.dir, `${description}.json`);
    await writeFile(
      spec,
      JSON.stringify({ ...shelterSpec, fields: { ...shelterSpec.fields, description } }),
    );
    const base = ["--spec", spec, "--bible", bible, "--profile", profile, "--runs", runs];
    return cli(["stage", ...base, "--candidates", "1", "--provider-script", script, "--json"]);
  };
  const first = await stage("first", passing);
  const second = await stage("second", passing);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(second.code, 0, second.stderr);
  const firstRun = JSON.parse(first.stdout);
  // Shipped stability entries leave sprite-strip QA with no deterministic failure to provoke, so
  // the first run records its only candidate as rejected, in the shape the loop writes.
  const record = join(firstRun.runDir, "run.json");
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
  const secondRun = JSON.parse(second.stdout);

  const status = await cli(["status", "--target", target, "--json"]);
  assert.equal(status.code, 0, status.stderr);
  const fields = JSON.parse(status.stdout);
  assert.deepEqual(
    fields.openRuns.map((r: { runId: string }) => r.runId),
    [secondRun.runId],
  );
  assert.deepEqual(fields.openRuns[0].staged, ["c1"]);
  assert.equal(fields.lessons.length, 1, first.stdout);
  const [lesson] = fields.lessons;
  assert.equal(lesson.runId, firstRun.runId);
  assert.equal(lesson.candidate, "c1");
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
