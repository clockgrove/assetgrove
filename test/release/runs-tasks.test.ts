import "../fixtures/temporary-cwd.ts";
import "../fixtures/env.ts";
import { settingsPath, stateDir } from "../fixtures/env.ts";
import { answeredRunning } from "../fixtures/held-call.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { connectMcp } from "../../src/testing/mcp.ts";
import { ANSWER_WITHIN_MS, startTask } from "../../src/runs/tasks.ts";
import { TreeServer } from "../../src/tree/serve.ts";

type Fields = Record<string, unknown>;

async function completedTask(t: TestContext) {
  const client = new Client({ name: "tasks", version: "0" });
  await connectMcp(client);
  t.after(() => client.close());
  const taskId = startTask(
    () => stateDir,
    "stage",
    [],
    Promise.resolve({ exitCode: 0, fields: {}, human: "" }),
  );
  const collected = await client.callTool({ name: "runs_result", arguments: { id: taskId } });
  const result = collected.structuredContent as Fields;
  assert.equal(result["ok"], true);
  return { client, taskId, result };
}

test("an outcome that cannot be written under the state directory is answered with notKept", async (t) => {
  const tasks = join(stateDir, "tasks");
  t.after(() => rm(tasks, { recursive: true, force: true }));
  await rm(tasks, { recursive: true, force: true });
  await writeFile(tasks, "a file, not a directory");
  const { client, taskId, result } = await completedTask(t);
  const path = join(tasks, `${taskId}.json`);
  assert.equal((result["notKept"] as Fields)["path"], path);
  const status = await client.callTool({ name: "runs_status", arguments: { id: taskId } });
  assert.equal(((status.structuredContent as Fields)["notKept"] as Fields)["path"], path);
});

test("a written outcome is read from its file, and a corrupt one is reported with its path", async (t) => {
  const { client, taskId, result } = await completedTask(t);
  assert.equal(result["notKept"], undefined);
  const path = join(stateDir, "tasks", `${taskId}.json`);
  await writeFile(path, "{ not json");
  const status = await client.callTool({ name: "runs_status", arguments: { id: taskId } });
  assert.equal(status.isError, true);
  const error = (status.structuredContent as { error: { message: string } }).error;
  assert.ok(error.message.includes(path), error.message);
});

test("a stored record without the outcome its status names is reported corrupt with its path", async (t) => {
  const { client, taskId } = await completedTask(t);
  const path = join(stateDir, "tasks", `${taskId}.json`);
  const { outcome: _, ...rest } = JSON.parse(await readFile(path, "utf8")) as Fields;
  await writeFile(path, JSON.stringify({ ...rest, status: "completed" }));
  for (const name of ["runs_status", "runs_result"]) {
    const answer = await client.callTool({ name, arguments: { id: taskId } });
    assert.equal(answer.isError, true, name);
    const doc = answer.structuredContent as { running?: boolean; error: { message: string } };
    assert.equal(doc.running, undefined, name);
    assert.ok(doc.error.message.includes(path) && /corrupt/.test(doc.error.message), name);
  }
});

test("a call whose settings moved the state directory keeps its task there, and collecting it twice gives the same result", async (t) => {
  const moved = join(dirname(stateDir), "state-moved");
  const before = await readFile(settingsPath, "utf8");
  t.after(() => writeFile(settingsPath, before));
  const { client, taskId, result } = await answeredRunning(undefined, async () => {
    const settings = JSON.parse(await readFile(settingsPath, "utf8")) as Fields;
    await writeFile(settingsPath, JSON.stringify({ ...settings, stateDir: moved }));
  });
  t.after(() => client.close());
  assert.equal(result["ok"], true, JSON.stringify(result));
  assert.ok(existsSync(join(moved, "tasks", `${taskId}.json`)));
  const again = await client.callTool({ name: "runs_result", arguments: { id: taskId } });
  assert.deepEqual(again.structuredContent, result);
});

test("collecting a finished call answers with its result even when its previews outlast the deadline", async (t) => {
  const { client, taskId, result } = await answeredRunning();
  t.after(() => client.close());
  let reached!: () => void;
  const preparing = new Promise<void>((done) => (reached = done));
  t.mock.method(TreeServer.prototype, "candidatePreviews", () => {
    reached();
    return new Promise(() => {});
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const collected = client.callTool(
    { name: "runs_result", arguments: { id: taskId } },
    { timeout: 60_000 },
  );
  await preparing;
  t.mock.timers.tick(ANSWER_WITHIN_MS);
  const again = await collected;
  t.mock.timers.reset();
  assert.deepEqual(again.structuredContent, result);
});
