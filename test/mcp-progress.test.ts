// suite: spine:mcp-session
import "./fixtures/env.ts";
import { approve, approveProfile, stateDir, useAttended } from "./fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { pidAlive } from "../src/runs/lock.ts";
import { ANSWER_WITHIN_MS } from "../src/runs/tasks.ts";
import { cli } from "../src/testing/cli.ts";
import { connectMcp } from "../src/testing/mcp.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "./fixtures/synthetic.ts";
import { threadGate } from "./fixtures/thread-gate.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const passingScript = fileURLToPath(new URL("./fixtures/script.ts", import.meta.url));

const temporary: string[] = [];
const clients: Client[] = [];
after(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await Promise.all(temporary.map((dir) => rm(dir, { recursive: true, force: true })));
});

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  delete env["VERCEL_AI_GATEWAY_API_KEY"];
  return env;
}

/** A paid scripted provider that takes `delayMs` per call and counts each call it answers. */
async function slowScript(dir: string, delayMs: number) {
  const script = join(dir, "slow.mjs");
  const events = join(dir, "slow.events");
  await writeFile(
    script,
    `import { appendFileSync } from "node:fs";
import base from ${JSON.stringify(pathToFileURL(passingScript).href)};
// The scripted provider calls the script synchronously: the delay blocks, as a slow call would.
const wait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${delayMs});
const answered = (kind) => appendFileSync(${JSON.stringify(events)}, kind + "\\n");
export default {
  paid: true,
  image: (r, i) => (wait(), answered("image"), base.image(r, i)),
  vision: (r, i) => (wait(), answered("vision"), base.vision(r, i)),
  cutout: () => (wait(), answered("cutout"), { answer: { type: "boolean", probability: 0 } }),
};`,
  );
  approve(script);
  const count = async () =>
    existsSync(events) ? (await readFile(events, "utf8")).split("\n").filter(Boolean).length : 0;
  return { script, count };
}

async function stageArgs(candidates = 1) {
  const world = await syntheticWorld();
  temporary.push(world.dir);
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  approveProfile(world.profile, { targetDir: world.targetDir });
  return { world, args: { spec, bible, profile, runs: world.runsDir, candidates } };
}

/**
 * The official client over stdio, against `assetgrove mcp` with the scripted provider: a server
 * process, for the test that stops one mid-run (test/spawn-allowlist.json).
 */
async function connect(script: string): Promise<{ client: Client; pid: number }> {
  const client = new Client({ name: "assetgrove-progress-test", version: "0.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["src/cli.ts", "mcp", "--provider-script", script],
    cwd: root,
    env: childEnv(),
    stderr: "pipe",
  });
  await client.connect(transport);
  clients.push(client);
  return { client, pid: transport.pid as number };
}

/** The request's WorkPlan, from the CLI's dry run. */
async function dryRun(
  args: Record<string, unknown>,
): Promise<{ jobs: { count: number }[]; runDir: string }> {
  const flags = Object.entries(args).flatMap(([k, v]) => [`--${k}`, String(v)]);
  const result = await cli(["stage", ...flags, "--dry-run", "--json"], {
    cwd: root,
    env: childEnv(),
  });
  assert.equal(result.code, 0, result.stderr);
  return JSON.parse(result.stdout);
}

async function journaled(runDir: string): Promise<number> {
  if (!existsSync(join(runDir, "calls"))) return 0;
  return (await readdir(join(runDir, "calls"))).filter((n) => /^[0-9a-f]{64}\.json$/.test(n))
    .length;
}

test("a stage with a progressToken receives at least one notification per job", async () => {
  const { world, args } = await stageArgs();
  const provider = await slowScript(world.dir, 0);
  const plan = await dryRun(args);
  const client = new Client({ name: "assetgrove-progress-test", version: "0.0.0" });
  await connectMcp(client, { providerScript: provider.script, env: childEnv() });
  clients.push(client);
  const updates: { progress: number; total?: number }[] = [];
  const result = await client.callTool(
    { name: "stage", arguments: args },
    { onprogress: (p) => updates.push(p) },
  );
  assert.equal(result.isError, false, JSON.stringify(result.structuredContent));
  assert.ok(plan.jobs.length > 0);
  assert.ok(
    updates.length >= plan.jobs.length,
    `${updates.length} notifications for ${plan.jobs.length} jobs`,
  );
  const total = plan.jobs.reduce((sum, j) => sum + j.count, 0);
  assert.ok(updates.every((u) => u.total === total));
  // One update per planned call, each job's calls among them: progress takes every value 1..total.
  assert.ok(plan.jobs.every((j) => j.count >= 1));
  const seen = new Set(updates.map((u) => u.progress));
  for (let k = 1; k <= total; k++) assert.ok(seen.has(k), `no update for call ${k} of ${total}`);
});

test("after the client closes mid-run, repeating the request in a new server completes with only the missing calls", async () => {
  const { world, args } = await stageArgs(2);
  const provider = await slowScript(world.dir, 400);
  const plan = await dryRun(args);
  const n = plan.jobs.reduce((sum, j) => sum + j.count, 0);

  const first = await connect(provider.script);
  let answered: () => void;
  const twoAnswered = new Promise<void>((done) => (answered = done));
  const call = first.client
    .callTool(
      { name: "stage", arguments: args },
      { onprogress: (p) => (p.progress >= 2 ? answered() : undefined), timeout: 120_000 },
    )
    .catch(() => undefined);
  await twoAnswered;
  await first.client.close();
  await call;
  // The server process ends when its client goes; wait until it has.
  for (let i = 0; i < 200 && pidAlive(first.pid); i++) await delay(50);
  assert.equal(pidAlive(first.pid), false, "the first server stopped");

  const k = await journaled(plan.runDir);
  const before = await provider.count();
  assert.ok(k >= 2 && k < n, `stopped mid-run: ${k} of ${n} calls journaled`);

  const second = await connect(provider.script);
  const result = await second.client.callTool(
    { name: "stage", arguments: args },
    { timeout: 120_000 },
  );
  assert.equal(result.isError, false, JSON.stringify(result.structuredContent));
  const document = result.structuredContent as { reused: boolean; runDir: string };
  assert.equal(document.reused, false);
  assert.equal(document.runDir, plan.runDir);
  assert.equal(await provider.count(), before + (n - k), `only the ${n - k} missing calls`);
  assert.equal(await journaled(plan.runDir), n);
});

test("a client without a progressToken that stops waiting at 60 s gets an answer in time, and the later answer equals the CLI's", async (t) => {
  const { world, args } = await stageArgs();
  const script = join(world.dir, "held.mjs");
  const events = join(world.dir, "held.events");
  const gate = threadGate();
  await writeFile(
    script,
    `import { appendFileSync } from "node:fs";
import base from ${JSON.stringify(pathToFileURL(passingScript).href)};
${gate.script}const held = (kind, run) => async (r, i) => {
  reach();
  await opened;
  appendFileSync(${JSON.stringify(events)}, kind + "\\n");
  return run(r, i);
};
export default {
  paid: true,
  image: held("image", base.image),
  vision: held("vision", base.vision),
  cutout: () => (appendFileSync(${JSON.stringify(events)}, "cutout\\n"), { answer: { type: "boolean", probability: 0 } }),
};`,
  );
  approve(script);
  const calls = async () =>
    existsSync(events) ? (await readFile(events, "utf8")).split("\n").length - 1 : 0;
  const plan = await dryRun(args);
  const total = plan.jobs.reduce((sum, j) => sum + j.count, 0);

  const client = new Client({ name: "assetgrove-progress-test", version: "0.0.0" });
  await connectMcp(client, { providerScript: script, env: childEnv() });
  clients.push(client);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    assert.ok(ANSWER_WITHIN_MS < 60_000);
    const first = client.callTool({ name: "stage", arguments: args }, { timeout: 60_000 });
    await gate.reached();
    t.mock.timers.tick(ANSWER_WITHIN_MS);
    const early = await first;
    assert.equal(early.isError, false);
    const runId = basename(plan.runDir);
    const { taskId } = early.structuredContent as { taskId: string };
    assert.match(taskId, /^t-[0-9a-f]{16}$/);
    const running = {
      running: true,
      taskId,
      status: "working",
      runId,
      runs: [{ runId, runDir: plan.runDir }],
      collect: { tool: "runs_result", arguments: { id: taskId } },
      ok: true,
      exitCode: 0,
    };
    assert.deepEqual(early.structuredContent, { ...running, command: "stage" });

    // The provider stays held past the client's 60 s wait: the run is still outstanding.
    t.mock.timers.tick(60_000 - ANSWER_WITHIN_MS + 1);
    const status = await client.callTool({ name: "runs_status", arguments: { id: taskId } });
    assert.equal((status.structuredContent as { status: string }).status, "working");
    assert.equal(await calls(), 0);
    gate.open();
    const later = await client.callTool({ name: "runs_result", arguments: { id: taskId } });
    assert.equal(later.isError, false, JSON.stringify(later.structuredContent));
    const document = later.structuredContent as { reused: boolean; runDir: string };
    assert.equal(document.runDir, plan.runDir);
    assert.equal(document.reused, false);
    assert.equal(await journaled(plan.runDir), total);
    const paid = await calls();

    t.mock.timers.reset();
    const cliResult = await cli(["runs", "result", taskId, "--json"], {
      cwd: root,
      env: childEnv(),
    });
    assert.equal(cliResult.code, 0, cliResult.stderr);
    assert.deepEqual(later.structuredContent, JSON.parse(cliResult.stdout));
    // The same run through the CLI's stage replays it: the same document, marked reused.
    const flags = Object.entries(args).flatMap(([k, v]) => [`--${k}`, String(v)]);
    const cliRun = await cli(["stage", ...flags, "--provider-script", script, "--json"], {
      cwd: root,
      env: childEnv(),
    });
    assert.equal(cliRun.code, 0, cliRun.stderr);
    assert.deepEqual({ ...document, reused: true }, JSON.parse(cliRun.stdout));
    assert.equal(await calls(), paid);
    assert.equal(await journaled(plan.runDir), total);
  } finally {
    t.mock.timers.reset();
    gate.close();
  }
});

test("a modern client whose spend form comes after the running answer reaches it by repeating the request, and the run completes once", async (t) => {
  useAttended();
  const { world, args } = await stageArgs();
  const plan = await dryRun(args);
  // Planning imports the script: its top-level wait holds planning, so the form comes late.
  const script = join(world.dir, "slow-plan.mjs");
  const gate = threadGate();
  await writeFile(
    script,
    `import base from ${JSON.stringify(pathToFileURL(passingScript).href)};
${gate.script}reach();
await opened;
export default { ...base, paid: true };`,
  );
  approve(script);

  const forms: unknown[] = [];
  const client = new Client(
    { name: "assetgrove-progress-test", version: "0.0.0" },
    {
      capabilities: { elicitation: { form: {} } },
      versionNegotiation: { mode: { pin: "2026-07-28" } },
    },
  );
  client.setRequestHandler("elicitation/create", async (request) => {
    forms.push(request.params);
    return { action: "accept", content: { approve: true } };
  });
  await connectMcp(client, { providerScript: script, env: childEnv() });
  clients.push(client);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const first = client.callTool({ name: "stage", arguments: args }, { timeout: 60_000 });
    await gate.reached();
    t.mock.timers.tick(ANSWER_WITHIN_MS);
    const early = (await first).structuredContent as { running: boolean; taskId: string };
    assert.equal(early.running, true);
    assert.equal(forms.length, 0);
    gate.open();
    const id = early.taskId;
    const collected = await client.callTool({ name: "runs_result", arguments: { id } });
    const refusal = collected.structuredContent as { exitCode: number; error: { code: string } };
    assert.equal(refusal.exitCode, 8);
    assert.equal(refusal.error.code, "confirmation_required");
    assert.equal(forms.length, 0);

    // The repeat returns the kept form at once; accepting it runs the stage.
    const repeated = await client.callTool({ name: "stage", arguments: args }, { timeout: 60_000 });
    const done = repeated.structuredContent as { exitCode: number; form: string; runDir: string };
    assert.equal(done.exitCode, 0, JSON.stringify(repeated.structuredContent));
    assert.equal(forms.length, 1);
    assert.equal(done.form, "accepted");
    assert.equal(done.runDir, plan.runDir);
    assert.equal(
      await journaled(plan.runDir),
      plan.jobs.reduce((n, j) => n + j.count, 0),
    );
  } finally {
    t.mock.timers.reset();
    gate.close();
  }
});

test("each early-answered call gets its own task id; a read-only server keeps its outcome in memory only", async (t) => {
  const { world, args } = await stageArgs();
  const script = join(world.dir, "held-plan.mjs");
  const gate = threadGate();
  await writeFile(
    script,
    `import base from ${JSON.stringify(pathToFileURL(passingScript).href)};
${gate.script}reach();
await opened;
export default base;`,
  );
  approve(script);
  const kept = () => readdir(join(stateDir, "tasks")).catch(() => []);
  const before = await kept();
  const client = new Client({ name: "assetgrove-progress-test", version: "0.0.0" });
  await connectMcp(client, { readOnly: true, providerScript: script, env: childEnv() });
  clients.push(client);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    // The same request under two runs directories has the same run id.
    const runsDirs = [world.runsDir, join(world.dir, "runs-b")];
    const calls = runsDirs.map((runs) =>
      client.callTool(
        { name: "estimate", arguments: { command: "stage", args: { ...args, runs } } },
        { timeout: 60_000 },
      ),
    );
    await gate.reached(2);
    t.mock.timers.tick(ANSWER_WITHIN_MS);
    const early = (await Promise.all(calls)).map(
      (r) => r.structuredContent as { running: boolean; taskId: string },
    );
    assert.ok(early.every((e) => e.running));
    assert.notEqual(early[0]?.taskId, early[1]?.taskId);
    gate.open();
    for (const [i, e] of early.entries()) {
      const collected = await client.callTool({ name: "runs_result", arguments: { id: e.taskId } });
      assert.equal(collected.isError, false, JSON.stringify(collected.structuredContent));
      // Compared as JSON text: a Windows path's backslashes are escaped there.
      const runs = JSON.stringify(runsDirs[i]).slice(1, -1);
      assert.ok(JSON.stringify(collected.structuredContent).includes(runs));
    }
    assert.deepEqual(await kept(), before);
  } finally {
    t.mock.timers.reset();
    gate.close();
  }
});

test("a call whose work holds the CPU still answers running on time, and the server answers other requests meanwhile", async (t) => {
  const { world, args } = await stageArgs();
  const script = join(world.dir, "spin.mjs");
  const release = join(world.dir, "release");
  // Written when a hold runs out its time unreleased: the server could not answer while it held.
  const spunOut = join(world.dir, "spun-out");
  const gate = threadGate();
  await writeFile(
    script,
    `import { existsSync, writeFileSync } from "node:fs";
import base from ${JSON.stringify(pathToFileURL(passingScript).href)};
${gate.script}const spin = (run) => (r, i) => {
  reach();
  const start = Date.now();
  while (!existsSync(${JSON.stringify(release)})) {
    if (Date.now() > start + 10_000) {
      writeFileSync(${JSON.stringify(spunOut)}, "");
      break;
    }
  }
  return run(r, i);
};
export default {
  paid: true,
  image: spin(base.image),
  vision: spin(base.vision),
  cutout: () => ({ answer: { type: "boolean", probability: 0 } }),
  holes: () => ({ answer: { type: "boolean", probability: 0 } }),
};`,
  );
  approve(script);
  const plan = await dryRun(args);

  const client = new Client({ name: "assetgrove-progress-test", version: "0.0.0" });
  await connectMcp(client, { providerScript: script, env: childEnv() });
  clients.push(client);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const first = client.callTool({ name: "stage", arguments: args }, { timeout: 60_000 });
    await gate.reached();
    const { tools } = await client.listTools();
    assert.ok(tools.some((tool) => tool.name === "stage"));
    t.mock.timers.tick(ANSWER_WITHIN_MS);
    const early = await first;
    assert.equal(early.isError, false);
    const { running, taskId } = early.structuredContent as { running: boolean; taskId: string };
    assert.equal(running, true);
    assert.match(taskId, /^t-[0-9a-f]{16}$/);
    const status = await client.callTool({ name: "runs_status", arguments: { id: taskId } });
    assert.equal((status.structuredContent as { status: string }).status, "working");
    // All three answers came while the first hold still held the CPU.
    assert.equal(existsSync(spunOut), false, "the server answered only once the hold ran out");

    await writeFile(release, "");
    const later = await client.callTool({ name: "runs_result", arguments: { id: taskId } });
    assert.equal(later.isError, false, JSON.stringify(later.structuredContent));
    const document = later.structuredContent as Record<string, unknown>;
    assert.equal(document["ok"], true);
    assert.equal(document["exitCode"], 0);
    assert.equal(document["runDir"], plan.runDir);
    assert.equal(document["reused"], false);

    // Repeating the call replays the finished run: the same document, marked reused.
    t.mock.timers.reset();
    const again = await client.callTool({ name: "stage", arguments: args });
    assert.deepEqual(again.structuredContent, { ...document, reused: true });
  } finally {
    t.mock.timers.reset();
    gate.close();
  }
});
