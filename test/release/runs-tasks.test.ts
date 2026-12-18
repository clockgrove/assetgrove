import "../fixtures/env.ts";
import { stateDir } from "../fixtures/env.ts";
import { answeredRunning } from "../fixtures/held-call.ts";
import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

type Fields = Record<string, unknown>;

test("an outcome that cannot be written under the state directory is answered with notKept", async (t) => {
  const tasks = join(stateDir, "tasks");
  t.after(() => rm(tasks, { recursive: true, force: true }));
  const { client, taskId, result } = await answeredRunning(async () => {
    await rm(tasks, { recursive: true, force: true });
    await writeFile(tasks, "a file, not a directory");
  });
  t.after(() => client.close());
  const path = join(tasks, `${taskId}.json`);
  assert.equal(result["ok"], true);
  assert.equal((result["notKept"] as Fields)["path"], path);
  const status = await client.callTool({ name: "runs_status", arguments: { id: taskId } });
  assert.equal(((status.structuredContent as Fields)["notKept"] as Fields)["path"], path);
});

test("a written outcome is read from its file, and a corrupt one is reported with its path", async (t) => {
  const { client, taskId, result } = await answeredRunning();
  t.after(() => client.close());
  assert.equal(result["notKept"], undefined);
  const path = join(stateDir, "tasks", `${taskId}.json`);
  await writeFile(path, "{ not json");
  const status = await client.callTool({ name: "runs_status", arguments: { id: taskId } });
  assert.equal(status.isError, true);
  const error = (status.structuredContent as { error: { message: string } }).error;
  assert.ok(error.message.includes(path), error.message);
});
