import { cli } from "../../src/testing/cli.ts";
import "../fixtures/env.ts";
import { approve, approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

const passingScript = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));

approve(passingScript);

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

function noKey(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env["VERCEL_AI_GATEWAY_API_KEY"];
  return env;
}

/** Stdout must be exactly one JSON document. */
// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
function doc(result: Result): Record<string, any> {
  return JSON.parse(result.stdout);
}

async function files() {
  const world = await syntheticWorld();
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  approveProfile(world.profile, { targetDir: world.targetDir });
  const base = ["--spec", spec, "--bible", bible, "--profile", profile, "--runs", world.runsDir];
  return { world, base };
}

test("a full run through a provider script stages candidates", async () => {
  const { world, base } = await files();
  const r = await cli(
    ["stage", ...base, "--candidates", "2", "--provider-script", passingScript, "--json"],
    { env: noKey() },
  );
  assert.equal(r.code, 0, r.stderr);
  const d = doc(r);
  assert.equal(d["exitCode"], 0);
  assert.equal(d["ok"], true);
  assert.equal(d["candidates"].length, 2);
  assert.ok(d["runDir"].startsWith(world.runsDir));
  assert.match(JSON.stringify(d["candidates"][0].provenance), /scripted:/);
});
