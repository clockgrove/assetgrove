import "../fixtures/temporary-cwd.ts";
import {
  approve,
  approveCommand,
  approveProfile,
  writeSettings,
  ledgerPath,
} from "../fixtures/env.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { createFile } from "mp4box";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";
import { ffmpegExecutable as ffmpeg } from "../fixtures/ffmpeg.ts";
import { videoDecodeToolIdentity } from "../../src/animation/video-decode.ts";
import { COPY_VIDEO_ARGS } from "../../src/silent-video.ts";
import { cli } from "../../src/testing/cli.ts";
import { spendRequest } from "../../src/runs/execute.ts";
import { writeRequest } from "../../src/commands/write-families.ts";
import { formLines, requestLines } from "../../src/confirm/prompt.ts";

test("Muse rejects an end pose before spend and carries limits through a silent scripted clip to hand-off", {
  skip: !ffmpeg,
}, async () => {
  const world = await syntheticWorld();
  const { dir, profile, targetDir } = world;
  const spec = join(dir, "spec.json"),
    bible = join(world.bibleDir, "BIBLE.md"),
    target = join(dir, "profile.json");
  await writeStyleBible(bible, world.bible);
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeFile(
    target,
    JSON.stringify({
      ...profile,
      style: { alpha: { mode: "soft" }, color: { rule: "full" } },
      manifest: { ...(profile.manifest as object), style: "{{profile.style?}}" },
    }),
  );
  const script = join(dir, "script.mjs");
  const clip = join(dir, "clip.mp4");
  execFileSync(ffmpeg!, [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=0xe8e8e8:s=160x120:r=24,drawbox=x=65:y=20:w=30:h=88:c=0x305080:t=fill",
    "-f",
    "lavfi",
    "-i",
    "sine",
    "-t",
    "1",
    clip,
  ]);
  await writeFile(
    script,
    `import {readFileSync} from "node:fs";
 export default {paid:true,image:()=>{throw Error()},video:()=>({costUsd:0.4,video:{mediaType:"video/mp4",bytes:readFileSync(${JSON.stringify(clip)})}}),
 vision:()=>({text:JSON.stringify({families:[{name:"shelter",frames:[1,2,3,4,5,6]}]})})};`,
  );
  const model = "meta/muse-video-2.0";
  writeSettings({ routes: { video: { model, provider: "scripted" } }, audio: { ffmpeg } });
  approve(script);
  approveProfile(profile, { targetDir });
  for (const args of [undefined, COPY_VIDEO_ARGS]) {
    const { hash, kind, argv } = videoDecodeToolIdentity(ffmpeg!, process.cwd(), args);
    approveCommand({ hash, kind, argv });
  }
  const args = [
    "generate-sheet",
    "--spec",
    spec,
    "--bible",
    bible,
    "--profile",
    target,
    "--runs",
    world.runsDir,
    "--imports",
    join(dir, "imports"),
    "--technique",
    "video",
    "--provider-script",
    script,
    "--json",
  ];
  const ledger = () => readFile(ledgerPath, "utf8").catch(() => "");
  const before = await ledger();
  const refused = await cli([...args, "--last-frame", join(dir, "key-pose.png")]);
  assert.equal(refused.code, 2, refused.stdout);
  assert.ok(refused.stdout.includes("klingai/kling-v2.6-i2v"), refused.stdout + refused.stderr);
  assert.equal(await ledger(), before);
  const dry = await cli([...args, "--dry-run"]);
  assert.equal(dry.code, 0, dry.stdout + dry.stderr);
  const work = JSON.parse(dry.stdout);
  const limits = work.jobs.find((j: { model: string }) => j.model === model).useLimits;
  assert.equal(limits.length, 2);
  const spend = spendRequest("generate-sheet", 1, work);
  const run = await cli(args);
  assert.equal(run.code, 0, run.stdout + run.stderr);
  const { generation, importDir } = JSON.parse(run.stdout);
  assert.deepEqual(generation.calls[0].useLimits, limits);
  assert.equal(generation.calls[0].parameters.aspectRatio, "1:1");
  const mp4 = createFile();
  mp4.appendBuffer(
    Object.assign(
      new Uint8Array(await readFile(join(importDir, generation.parameters.video.file))).buffer,
      { fileStart: 0 },
    ),
  );
  mp4.flush();
  assert.equal(mp4.moov.traks.length, 1);
  const grouping = {
    status: "confirmed",
    families: [{ name: "shelter", frames: [1, 2, 3, 4, 5, 6], reason: "the cycle" }],
    unassigned: [],
  };
  const handoff = await writeRequest({
    importDir,
    targetDir,
    jitterBoundPx: 1,
    grouping,
  });
  for (const request of [spend, handoff]) {
    for (const { url, text, asOf } of limits) {
      for (const part of [url, text, asOf]) {
        assert.ok(requestLines(request).join("\n").includes(part));
        assert.ok(
          formLines(request).lines.some((line) => line.includes(part)),
          JSON.stringify(formLines(request)),
        );
      }
    }
  }
  const path = join(dir, "confirmed.json");
  await writeFile(path, JSON.stringify(grouping));
  const written = await cli([
    "write-families",
    "--import",
    importDir,
    "--target",
    targetDir,
    "--grouping",
    path,
    "--json",
  ]);
  assert.equal(written.code, 0, written.stdout + written.stderr);
  const { manifestPath } = JSON.parse(written.stdout).families[0].result;
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert.deepEqual(manifest.provenance.generated.calls[0].useLimits, limits);
});
