/**
 * A `stage` call on a synthetic world that answers running through the real early-answer path
 * (#1184): its scripted provider is held past ANSWER_WITHIN_MS under a mocked clock. `beforeStart`
 * runs once the server is up, before the call; `beforeEnd` runs before the provider is released;
 * `runs_result` then collects the call.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { ANSWER_WITHIN_MS } from "../../src/runs/tasks.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { approve, approveProfile } from "./env.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "./synthetic.ts";

const base = pathToFileURL(fileURLToPath(new URL("./script.ts", import.meta.url))).href;

export async function answeredRunning(beforeEnd = async () => {}, beforeStart = async () => {}) {
  const world = await syntheticWorld();
  const [spec, bible, profile] = ["spec.json", "bible/BIBLE.md", "profile.json"].map((f) =>
    join(world.dir, f),
  );
  await writeFile(spec!, JSON.stringify(shelterSpec));
  await writeStyleBible(bible!, world.bible);
  await writeFile(profile!, JSON.stringify(world.profile));
  approveProfile(world.profile, { targetDir: world.targetDir });
  const args = { spec, bible, profile, runs: world.runsDir, candidates: 1 };
  const script = join(world.dir, "held.mjs");
  await writeFile(
    script,
    `import base from ${JSON.stringify(base)};
const hold = (run) => async (r, i) => (globalThis.heldReached(), await globalThis.heldGate, run(r, i));
export default { ...base, image: hold(base.image), vision: hold(base.vision) };`,
  );
  approve(script);
  const g = globalThis as Record<string, unknown>;
  let release!: () => void;
  const started = new Promise<void>((done) => (g["heldReached"] = done));
  g["heldGate"] = new Promise<void>((done) => (release = done));
  const client = new Client({ name: "held-call", version: "0.0.0" });
  await connectMcp(client, { providerScript: script });
  await beforeStart();
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const first = client.callTool({ name: "stage", arguments: args }, { timeout: 60_000 });
    await started;
    mock.timers.tick(ANSWER_WITHIN_MS);
    const { taskId } = (await first).structuredContent as { taskId: string };
    await beforeEnd();
    release();
    const result = await client.callTool({ name: "runs_result", arguments: { id: taskId } });
    return { client, taskId, result: result.structuredContent as Record<string, unknown> };
  } finally {
    mock.timers.reset();
  }
}
