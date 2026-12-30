import { approve, ledgerPath, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { audioProject, cleanAudioProjects } from "../fixtures/audio-project.ts";
import { cli } from "../../src/testing/cli.ts";

const script = fileURLToPath(new URL("../fixtures/speech-script.ts", import.meta.url));
approve(script);
after(cleanAudioProjects);

const model = "deepgram/aura-2";
const voices = ["luna", "thalia"].map((id) => ({ id, settings: {} }));
const speech = { kind: "speech", assetId: "narrator" };
const transcript = "Look!";
const audition = { ...speech, transcript, voices };

async function command(spec: Record<string, unknown>) {
  writeSettings({
    routes: { speech: { provider: "scripted", model, estimatedCostUsd: 0.07 } },
  });
  const p = await audioProject();
  return [
    "stage",
    "--spec",
    await p.spec(spec),
    "--bible",
    p.bible,
    "--profile",
    p.profilePath,
    "--runs",
    p.runs,
    "--provider-script",
    script,
    "--json",
  ];
}

async function stage(args: string[]) {
  const result = await cli(args);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

test("audition reuses the finished run without spending again", async () => {
  const args = await command(audition);
  const first = await stage(args);
  assert.equal(first["candidates"].length, 2);
  const spent = await readFile(ledgerPath, "utf8");
  const again = await stage([...args, "--candidates", "2"]);
  assert.equal(again["digest"], first["digest"]);
  assert.equal(again["runDir"], first["runDir"]);
  assert.equal(again["reused"], true);
  assert.equal(await readFile(ledgerPath, "utf8"), spent);
});

test("recorded audition options match the two planned candidates", async () => {
  for (const flags of [[], ["--candidates", "2"]]) {
    const args = await command(audition);
    const run = await stage([...args, ...flags]);
    const request = JSON.parse(await readFile(join(run["runDir"], "request.json"), "utf8"));
    assert.equal(request.candidates, 2);
    assert.equal(request.options.candidates, 2);
  }
});

async function sameCount(spec: Record<string, unknown>, count: number) {
  const args = [...(await command(spec)), "--dry-run"];
  const implicit = await stage(args);
  const explicit = await stage([...args, "--candidates", String(count)]);
  assert.equal(implicit["candidates"], count);
  assert.equal(implicit["digest"], explicit["digest"]);
}

const lines = voices.map((voice, i) => ({
  speaker: String(i),
  transcript,
  cast: { voice, providerId: "scripted", modelId: model, gateway: "vercel" },
}));

test("single candidate is implicit for a saved cast", async () => {
  await sameCount({ ...speech, transcript, cast: lines[0]!.cast }, 1);
});

test("single candidate is implicit for a conversation", async () => {
  await sameCount({ ...speech, lines }, 1);
});

test("invalid speech count is refused for two voices", async () => {
  const result = await cli([...(await command(audition)), "--candidates", "3"]);
  assert.equal(result.code, 2);
  assert.equal(JSON.parse(result.stdout)["error"].code, "invalid_input");
});

test("ordinary stage requests still default to four candidates", async () => {
  await sameCount({ kind: "sfx", assetId: "door", brief: "a door creaks", maxDurationS: 2 }, 4);
});
