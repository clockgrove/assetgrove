import assert from "node:assert/strict";
import { cli as run } from "../../src/testing/cli.ts";
import { inProject } from "./request-change.ts";
import {
  AUDIO_SCRIPT,
  confirm,
  doc,
  type AudioProject,
  type CliResult,
  type Doc,
} from "./audio-project.ts";
export * from "./audio-project.ts";

// Scripted runs must never inherit a live gateway key.
delete process.env["VERCEL_AI_GATEWAY_API_KEY"];

// The release files run serially within their own process. Keep target-relative
// lookups, including Git's, in the project for the duration of each command.
export async function cli(args: string[], cwd?: string): Promise<CliResult> {
  const result = cwd ? await inProject(cwd, () => run(args)) : await run(args);
  return { ...result, signal: result.signal ?? null };
}

async function confirmed(args: string[], cwd?: string): Promise<Doc> {
  const asked = await cli(args, cwd);
  assert.equal(asked.code, 8, asked.stdout + asked.stderr);
  await confirm(doc(asked)["error"].confirmation.id);
  const done = await cli(args, cwd);
  assert.equal(done.code, 0, done.stdout + done.stderr);
  return doc(done);
}

export function stageAudio(p: AudioProject, specPath: string, script = AUDIO_SCRIPT) {
  return confirmed([
    "stage",
    "--spec",
    specPath,
    "--bible",
    p.bible,
    "--profile",
    p.profilePath,
    "--runs",
    p.runs,
    "--candidates",
    "1",
    "--provider-script",
    script,
    "--json",
  ]);
}

export function pickAudio(p: AudioProject, runDir: string) {
  return confirmed(
    ["pick", "--run", runDir, "--candidate", "c1", "--target", p.target, "--json"],
    p.target,
  );
}

export async function pickedAudio(
  p: AudioProject,
  spec: Record<string, unknown>,
  script = AUDIO_SCRIPT,
) {
  const staged = await stageAudio(p, await p.spec(spec), script);
  const picked = await pickAudio(p, staged["runDir"]);
  return { staged, picked };
}
