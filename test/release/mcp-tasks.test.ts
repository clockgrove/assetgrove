import "../fixtures/env.ts";
import { approve, approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { TasksClientExtension } from "@modelcontextprotocol/client/ext/tasks";
import { InMemoryTaskStore } from "@modelcontextprotocol/server/ext/tasks";
import { askTask } from "../../src/mcp.ts";
import { ANSWER_WITHIN_MS } from "../../src/runs/tasks.ts";
import { cli } from "../../src/testing/cli.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const base = pathToFileURL(fileURLToPath(new URL("../fixtures/script.ts", import.meta.url))).href;
const temporary: string[] = [];
const clients: Client[] = [];
after(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await Promise.all(temporary.map((dir) => rm(dir, { recursive: true, force: true })));
});

// The prompt-policy call precedes every held call; the scripted provider answers it unheld, uncounted.
const FREE = 1;
type Doc = { ok: boolean; exitCode: number; error: { code: string } };

/** A stage request, a held scripted provider counting the calls it answers, and its plan. */
async function held() {
  const world = await syntheticWorld();
  temporary.push(world.dir);
  const [spec, bible, profile] = ["spec.json", "bible/BIBLE.md", "profile.json"].map((f) =>
    join(world.dir, f),
  );
  await writeFile(spec!, JSON.stringify(shelterSpec));
  await writeStyleBible(bible!, world.bible);
  await writeFile(profile!, JSON.stringify(world.profile));
  approveProfile(world.profile, { targetDir: world.targetDir });
  const args = { spec, bible, profile, runs: world.runsDir, candidates: 2 };
  const script = join(world.dir, "held.mjs");
  const events = join(world.dir, "held.events");
  await writeFile(
    script,
    `import { appendFileSync } from "node:fs";
import base from ${JSON.stringify(base)};
const held = (kind, run) => async (r, i) => {
  globalThis.heldReached();
  await globalThis.heldGate;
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
  const flags = Object.entries(args).flatMap(([k, v]) => [`--${k}`, String(v)]);
  const dry = await cli(["stage", ...flags, "--dry-run", "--json"], { cwd: root });
  assert.equal(dry.code, 0, dry.stderr);
  const plan = JSON.parse(dry.stdout) as { jobs: { count: number }[]; runDir: string };
  const g = globalThis as Record<string, unknown>;
  let release!: () => void;
  let reached!: () => void;
  g["heldGate"] = new Promise<void>((done) => (release = done));
  const started = new Promise<void>((done) => (g["heldReached"] = reached = done));
  // Both clients speak 2026-07-28: the tasks capability is all that tells them apart.
  const connect = async (tasks?: TasksClientExtension) => {
    const client = new Client(
      { name: "mcp-tasks-test", version: "0.0.0" },
      {
        versionNegotiation: { mode: { pin: "2026-07-28" } },
        ...(tasks && { extensions: [tasks] }),
      },
    );
    await connectMcp(client, { providerScript: script });
    clients.push(client);
    return client;
  };
  return {
    args,
    release,
    started,
    connect,
    total: plan.jobs.reduce((sum, j) => sum + j.count, 0),
    answered: async () =>
      existsSync(events) ? (await readFile(events, "utf8")).split("\n").filter(Boolean).length : 0,
    journaled: async () =>
      existsSync(join(plan.runDir, "calls"))
        ? (await readdir(join(plan.runDir, "calls"))).filter((n) => /^[0-9a-f]{64}\.json$/.test(n))
            .length
        : 0,
  };
}

const collect = async (client: Client, id: string) =>
  (await client.callTool({ name: "runs_result", arguments: { id } })).structuredContent as Doc;

test("a client that offers tasks gets a task for stage, and its result is the finished call's", async () => {
  const w = await held();
  const tasks = new TasksClientExtension();
  const client = await w.connect(tasks);
  const outcome = await tasks.callTool({ name: "stage", arguments: w.args });
  assert.equal(outcome.kind, "task");
  if (outcome.kind !== "task") return;
  const id = outcome.task.taskId;
  assert.match(id, /^t-[0-9a-f]{16}$/);
  await w.started;
  assert.equal(await w.answered(), 0);
  assert.equal((await tasks.get(id)).status, "working");
  w.release();
  const done = await tasks.waitFor(id, { pollIntervalMs: 10 });
  assert.equal(done.status, "completed");
  if (done.status !== "completed") return;
  const result = done.result as { isError?: boolean; structuredContent: Doc };
  assert.notEqual(result.isError, true, JSON.stringify(result.structuredContent));
  assert.equal(result.structuredContent.ok, true);
  assert.deepEqual(result.structuredContent, await collect(client, id));
  assert.equal(await w.journaled(), w.total);
});

test("a client without tasks gets #1184's running answer, and collects the call's result", async (t) => {
  const w = await held();
  const client = await w.connect();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let early: Record<string, unknown>;
  try {
    const first = client.callTool({ name: "stage", arguments: w.args }, { timeout: 60_000 });
    await w.started;
    t.mock.timers.tick(ANSWER_WITHIN_MS);
    early = (await first).structuredContent as Record<string, unknown>;
  } finally {
    t.mock.timers.reset();
  }
  const id = early["taskId"] as string;
  assert.match(id, /^t-[0-9a-f]{16}$/);
  assert.equal(early["running"], true);
  assert.equal(early["status"], "working");
  assert.deepEqual(early["collect"], { tool: "runs_result", arguments: { id } });
  w.release();
  assert.equal((await collect(client, id)).ok, true);
  assert.equal(await w.journaled(), w.total);
});

test("cancelling the task stops the run; repeating the request pays only what is missing", async () => {
  const w = await held();
  const tasks = new TasksClientExtension();
  const client = await w.connect(tasks);
  const outcome = await tasks.callTool({ name: "stage", arguments: w.args });
  assert.equal(outcome.kind, "task");
  if (outcome.kind !== "task") return;
  const id = outcome.task.taskId;
  await w.started;
  await tasks.cancel(id);
  w.release();
  assert.equal((await tasks.waitFor(id, { pollIntervalMs: 10 })).status, "cancelled");
  const stopped = await collect(client, id);
  assert.equal(stopped.ok, false);
  assert.equal(stopped.exitCode, 4);
  assert.equal(stopped.error.code, "provider_error");
  const paid = await w.answered();
  assert.ok(paid > 0 && paid < w.total - FREE, `${paid} of ${w.total} calls answered`);
  assert.equal(await w.journaled(), paid + FREE);

  const plain = await w.connect();
  const again = await plain.callTool({ name: "stage", arguments: w.args }, { timeout: 120_000 });
  assert.equal(again.isError, false, JSON.stringify(again.structuredContent));
  assert.equal(await w.answered(), w.total - FREE);
  assert.equal(await w.journaled(), w.total);
});

test("a task asks each of its forms under a key of its own, and reads each answer from it", async () => {
  const store = new InMemoryTaskStore();
  after(() => store.close());
  const { taskId } = await store.create({
    ttlMs: 60_000,
    clientCapabilities: { elicitation: { form: {} } },
  });
  const ask = askTask(store.handle(taskId));
  const form = {
    mode: "form" as const,
    message: "Approve?",
    requestedSchema: {
      type: "object" as const,
      properties: { approve: { type: "boolean" as const } },
    },
  };
  const answerNext = async () => {
    for (;;) {
      const task = (await store.get(taskId)) as { status: string; inputRequests?: object };
      if (task.status === "input_required" && task.inputRequests) {
        const [key] = Object.keys(task.inputRequests);
        await store.update(taskId, { [key!]: { action: "accept", content: { approve: true } } });
        return key;
      }
      await new Promise((done) => setImmediate(done));
    }
  };
  const keys: (string | undefined)[] = [];
  for (let round = 0; round < 2; round++) {
    const answered = answerNext();
    assert.deepEqual(await ask(form), { action: "accept", content: { approve: true } });
    keys.push(await answered);
  }
  assert.equal(new Set(keys).size, 2, `keys ${keys.join(", ")}`);
});
