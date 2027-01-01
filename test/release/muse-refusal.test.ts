import "../fixtures/temporary-cwd.ts";
import { approveCommand, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { videoDecodeToolIdentity } from "../../src/animation/video-decode.ts";
import { CommandRefusedError } from "../../src/approvals.ts";
import { COPY_VIDEO_ARGS } from "../../src/silent-video.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { museVideo } from "../../src/muse-video.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { Journal, withRunScope } from "../../src/runs/journal.ts";
import { loadSettings } from "../../src/settings.ts";
import { ClipError, generateVideoCycle } from "../../src/sheet/video.ts";
import { ffmpegExecutable as ffmpeg } from "../fixtures/ffmpeg.ts";
import { shelterSpec, syntheticWorld } from "../fixtures/synthetic.ts";

test("an unreadable Muse answer records the charge and replays without another video call", {
  skip: !ffmpeg,
}, async () => {
  const world = await syntheticWorld();
  writeSettings({ audio: { ffmpeg: ffmpeg! } });
  const bytes = new Uint8Array([1, 2, 3]);
  const provider = new ScriptedProvider({
    image: () => assert.fail(),
    vision: () => ({ text: "" }),
    video: () => ({ video: { mediaType: "video/mp4", bytes }, costUsd: 0.4 }),
  });
  let answer: ReturnType<ScriptedProvider["generateVideo"]> | undefined;
  Object.assign(provider, {
    jobs: {
      video: {
        submit: async (request: Parameters<ScriptedProvider["generateVideo"]>[0]) => {
          answer = provider.generateVideo(request);
          return "muse-job";
        },
        status: async () => "done",
        result: () => answer,
      },
    },
  });
  for (const reused of [undefined, false, true]) {
    const projectDir = reused === undefined ? tmpdir() : process.cwd();
    for (const args of [undefined, COPY_VIDEO_ARGS]) {
      const { hash, kind, argv } = videoDecodeToolIdentity(ffmpeg!, projectDir, args);
      approveCommand({ hash, kind, argv });
    }
    const journal = new Journal(world.dir, "muse");
    const progress: boolean[] = [];
    const error = await withRunScope({ journal, onCall: (p) => progress.push(p.reused) }, () =>
      generateVideoCycle({
        spec: shelterSpec,
        specDir: world.dir,
        bible: world.bible,
        bibleDir: world.bibleDir,
        profile: world.profile,
        routes: { ...defaultRoutes, video: museVideo },
        provider,
        importsDir: join(world.dir, "imports"),
        capUsd: 5,
        decode: { gate: { settings: loadSettings() }, projectDir },
      }),
    ).catch((e: unknown) => e);
    if (reused === undefined) {
      assert.ok(error instanceof CommandRefusedError, String(error));
      assert.equal(journal.openJobs().length, 1);
      assert.equal(journal.count(), 0);
      continue;
    }
    assert.ok(error instanceof ClipError, String(error));
    const record = JSON.parse(await readFile(error.kept, "utf8"));
    assert.equal(record.costUsd, 0.4);
    assert.equal(record.generation.calls[0].requestId, "scripted-video-0");
    assert.equal(
      record.generation.parameters.video.sha256,
      createHash("sha256").update(bytes).digest("hex"),
    );
    assert.deepEqual(progress, [reused]);
    assert.equal(journal.count(), 1);
    assert.deepEqual(journal.openJobs(), []);
  }
  assert.equal(provider.calls.length, 1);
});
