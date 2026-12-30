import { stateDir } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { soundProvider } from "../../src/gateway/codex-sound.ts";
import { jobKey } from "../../src/runs/journal.ts";

test("a failed Sound download keeps the signed URL out of the provider error", async () => {
  const key = jobKey("run", "audio", 1);
  const secret = "private-take-marker";
  const url = "https://example.invalid/audio?sig=" + secret;
  const dir = join(stateDir, "codex-sound");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, key),
    JSON.stringify({ url, size: 1, codexVersion: "0.177.3", pluginVersion: "1.0.24" }),
  );
  let requested;
  const jobs = soundProvider("studio", stateDir, async (address) => {
    requested = String(address);
    throw new Error(requested);
  }).jobs!.audio!;
  try {
    await assert.rejects(jobs.result(key, { model: "sound", prompt: "rain" }), (error: Error) => {
      assert.ok(!error.message.includes(secret));
      return true;
    });
    assert.equal(requested, url);
  } finally {
    await jobs.releaseReceipt!(key);
  }
});
