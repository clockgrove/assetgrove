/**
 * Audio candidate previews over MCP: a staged master under the read cap is `audio`
 * content, a longer one a `file://` link, the pick form names the same file and sha256 the digest
 * covers, and changing a candidate's bytes leaves it without a preview and refuses its pick.
 */
import "../fixtures/env.ts";
import { stateDir, useAttended } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import type { ElicitRequest, ElicitResult } from "@modelcontextprotocol/client";
import { connectMcp } from "../../src/testing/mcp.ts";
import { TreeServer } from "../../src/tree/serve.ts";
import { AUDIO_SCRIPT, audioProject, cleanAudioProjects } from "../fixtures/audio-cli.ts";
import type { Doc } from "../fixtures/audio-cli.ts";

type Answer = (form: ElicitRequest["params"]) => Promise<ElicitResult> | ElicitResult;

const MODERN = "2026-07-28";

const clients: Client[] = [];
after(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await cleanAudioProjects();
});

async function connect(
  answer?: Answer,
): Promise<{ client: Client; forms: ElicitRequest["params"][] }> {
  const forms: ElicitRequest["params"][] = [];
  const client = new Client(
    { name: "assetgrove-audio-mcp-test", version: "0.0.0" },
    {
      ...(answer && { capabilities: { elicitation: { form: {} } } }),
      versionNegotiation: { mode: { pin: MODERN } },
    },
  );
  if (answer) {
    client.setRequestHandler("elicitation/create", async (request) => {
      forms.push(request.params);
      return answer(request.params);
    });
  }
  const env = { ...process.env };
  delete env["VERCEL_AI_GATEWAY_API_KEY"];
  await connectMcp(client, { providerScript: AUDIO_SCRIPT, env });
  clients.push(client);
  return { client, forms };
}

const sfx = {
  kind: "sfx",
  assetId: "tick",
  subject: "den",
  brief: "a clock tick",
  maxDurationS: 0.25,
};
const ambience = {
  kind: "ambience",
  assetId: "wind",
  subject: "den",
  brief: "wind in pines",
  loopS: 2,
};

let rounds = 0;

async function stageRun(spec: Record<string, unknown>) {
  const p = await audioProject();
  const args = {
    spec: await p.spec(spec),
    bible: p.bible,
    profile: p.profilePath,
    runs: p.runs,
    candidates: 1,
    round: ++rounds,
  };
  const { client } = await connect();
  const result = await client.callTool({ name: "stage", arguments: args });
  const doc = result.structuredContent as Doc;
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
  const content = result.content as Array<{ type: string; [k: string]: unknown }>;
  return {
    target: p.target,
    profilePath: p.profilePath,
    args,
    content,
    doc,
    runDir: doc["runDir"] as string,
    client,
  };
}

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const candidateOf = async (runDir: string) =>
  (JSON.parse(await readFile(join(runDir, "run.json"), "utf8")) as Doc)["candidates"][0] as Doc;

/** Flips a sample byte near the end, so the file is still a valid WAV. */
async function flipSample(file: string) {
  const bytes = await readFile(file);
  bytes[bytes.length - 3] = bytes[bytes.length - 3]! ^ 0x55;
  await writeFile(file, bytes);
}

const fields = (form: ElicitRequest["params"]) =>
  Object.keys((form as { requestedSchema: { properties: object } }).requestedSchema.properties);

const acceptAll =
  (candidate = "c1"): Answer =>
  (form): ElicitResult =>
    fields(form).includes("candidate")
      ? { action: "accept", content: { candidate, note: "chosen in the form" } }
      : { action: "accept", content: { approve: true } };

test("MCP previews a staged sfx under the read cap and refuses a pick after the bytes change", async () => {
  const { target, args, client, content, runDir, doc: staged } = await stageRun(sfx);
  const audio = content.filter((c) => c.type === "audio");
  assert.equal(audio.length, 1);
  assert.equal(
    content.some((c) => c.type === "resource_link" && String(c["name"]).endsWith("preview")),
    false,
  );
  const bytes = Buffer.from(audio[0]!["data"] as string, "base64");
  const candidate = await candidateOf(runDir);
  assert.equal(candidate["id"], "c1");
  assert.equal(sha(bytes), candidate["sha256"]);
  assert.deepEqual(bytes, await readFile(join(runDir, "c1.wav")));
  assert.equal(audio[0]!["mimeType"], "audio/wav");
  if (typeof staged["contactSheet"] === "string")
    assert.equal(content.filter((c) => c.type === "image").length, 1);

  await flipSample(join(runDir, "c1.wav"));
  const previews = await new TreeServer(target, stateDir).candidatePreviews(runDir);
  assert.deepEqual(previews, []);
  const replay = await client.callTool({ name: "stage", arguments: args });
  assert.equal(
    (replay.content as Array<{ type: string }>).some((c) => c.type === "audio"),
    false,
  );
  useAttended();
  const { client: picker, forms } = await connect(acceptAll("c1"));
  const picked = await picker.callTool({
    name: "pick",
    arguments: { run: runDir, target },
  });
  const doc = picked.structuredContent as Doc;
  assert.equal(doc["exitCode"], 2);
  assert.equal(doc["error"].code, "invalid_input");
  assert.ok(forms.every((f) => !f.message.includes("file://")));
  assert.equal(existsLibraryFile(target), false);
});

test("bytes changed while the pick form is open: the pick is refused and no library file is written", async () => {
  const { target, runDir } = await stageRun(sfx);
  useAttended();
  const { client } = await connect(async () => {
    await flipSample(join(runDir, "c1.wav"));
    return { action: "accept", content: { candidate: "c1" } };
  });
  const picked = await client.callTool({
    name: "pick",
    arguments: { run: runDir, target },
  });
  const doc = picked.structuredContent as Doc;
  assert.equal(doc["exitCode"], 2);
  assert.equal(doc["error"].code, "invalid_input");
  assert.equal(existsLibraryFile(target), false);
});

test("a candidate's recorded sha256 changed while the pick form is open: the pick exits 2 plan_changed and writes nothing", async () => {
  const { target, runDir } = await stageRun(sfx);
  useAttended();
  const runFile = join(runDir, "run.json");
  const { client } = await connect(async () => {
    const run = JSON.parse(await readFile(runFile, "utf8")) as Doc;
    run["candidates"][0].sha256 = "0".repeat(64);
    await writeFile(runFile, JSON.stringify(run));
    return { action: "accept", content: { candidate: "c1" } };
  });
  const picked = await client.callTool({
    name: "pick",
    arguments: { run: runDir, target },
  });
  const doc = picked.structuredContent as Doc;
  assert.equal(doc["exitCode"], 2, JSON.stringify(doc["error"]));
  assert.equal(doc["error"].code, "plan_changed");
  assert.equal(existsLibraryFile(target), false);
});

function existsLibraryFile(targetDir: string): boolean {
  return (
    existsSync(join(targetDir, "assets", "tick.wav")) ||
    existsSync(join(targetDir, "assets", "tick.md"))
  );
}

test("MCP links an ambience over the read cap and picks it through a form without a hash", async () => {
  const { target, profilePath, content, runDir } = await stageRun(ambience);
  assert.equal(
    content.some((c) => c.type === "audio"),
    false,
  );
  const links = content.filter(
    (c) => c.type === "resource_link" && String(c["name"]) === "c1 preview",
  );
  assert.equal(links.length, 1);
  const url = String(links[0]!["uri"]);
  assert.ok(url.startsWith("file://"));
  assert.equal(realpathSync(fileURLToPath(url)), realpathSync(join(runDir, "c1.wav")));
  const candidate = await candidateOf(runDir);
  assert.match(String(links[0]!["description"]), new RegExp(String(candidate["sha256"])));

  useAttended();
  const { client, forms } = await connect(acceptAll("c1"));
  const picked = await client.callTool({
    name: "pick",
    arguments: { run: runDir, target },
  });
  const doc = picked.structuredContent as Doc;
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));

  // The preview line names the staged file and carries no hash; the sha256 stays in the result.
  const message = forms[0]!.message;
  assert.ok(
    message.split("\n").some((l) => l.includes("c1.wav")),
    message,
  );
  assert.ok(!message.includes(candidate["sha256"]), message);
  assert.match(candidate["sha256"], /^[0-9a-f]{64}$/);
  const checked = await client.callTool({
    name: "library_check",
    arguments: { target, profile: profilePath },
  });
  assert.equal(
    (checked.structuredContent as Doc)["ok"],
    true,
    JSON.stringify(checked.structuredContent),
  );
});
