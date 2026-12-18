/**
 * A confirmation form as a phone shows it, and how it ended (issue #1071): the message reads in a
 * narrow plain-text card, and every tool result says whether the person accepted, declined or
 * cancelled the form, or that none could be shown.
 */
import "./fixtures/env.ts";
import { approve, approveProfile, settingsPath, useAttended } from "./fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import type { ElicitRequest, ElicitResult } from "@modelcontextprotocol/client";
import { formOutcome, offersFinal } from "../src/confirm/mcp.ts";
import { shownId } from "../src/confirm/prompt.ts";
import { connectMcp } from "../src/testing/mcp.ts";
import type { McpServerOptions } from "../src/testing/mcp.ts";
import { gitTarget } from "./fixtures/git.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "./fixtures/synthetic.ts";

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;
type Form = ElicitRequest["params"];
type Answer = (form: Form) => ElicitResult;

const clients: Client[] = [];
after(async () => {
  await Promise.all(clients.map((c) => c.close()));
});

/** The in-process server; with `answer` the client declares form elicitation and answers so. */
async function connect(
  answer?: Answer,
  server?: McpServerOptions,
): Promise<{ client: Client; forms: Form[] }> {
  const forms: Form[] = [];
  const client = new Client(
    { name: "forms-test", version: "0" },
    {
      ...(answer && { capabilities: { elicitation: { form: {} } } }),
      versionNegotiation: { mode: { pin: "2026-07-28" } },
    },
  );
  if (answer)
    client.setRequestHandler("elicitation/create", (request) => {
      forms.push(request.params);
      return answer(request.params);
    });
  await connectMcp(client, server);
  clients.push(client);
  return { client, forms };
}

/** The phone check's change: a $20 monthly key-budget limit on the gateway. */
const LIMIT = { provider: "vercel-ai-gateway", kind: "key-budget", usd: 20, period: "monthly" };

async function change(client: Client): Promise<Doc> {
  const result = await client.callTool({ name: "settings_change", arguments: { limits: [LIMIT] } });
  return result.structuredContent as Doc;
}

/** Submits the form with every field at its default. */
const accept: Answer = (form) => ({
  action: "accept",
  content: Object.fromEntries(
    Object.entries(
      (form as unknown as { requestedSchema: { properties: Record<string, Doc> } }).requestedSchema
        .properties,
    ).map(([k, v]) => [k, v["default"]]),
  ),
});

test("a settings form's message is one line per change, names the file once and shortens the digest; accepting it says form accepted", async () => {
  useAttended();
  const { client, forms } = await connect(accept);
  const done = await change(client);
  assert.equal(done["exitCode"], 0, JSON.stringify(done["error"]));
  assert.equal(done["method"], "elicitation");
  assert.equal(done["form"], "accepted");
  assert.deepEqual(done["written"], ["providers.vercel-ai-gateway.limit"]);
  const id = done["id"] as string;
  assert.match(id, /^[0-9a-f]{64}$/);

  assert.equal(forms.length, 1);
  const message = forms[0]!.message;
  const lines = message.split("\n");
  // The first line, then the one change, the file and the shortened digest, each its own item.
  assert.equal(lines.length, 4, message);
  assert.ok(lines.slice(1).every((line) => line.startsWith("- ")));
  assert.ok(!lines[0]!.includes(settingsPath));
  assert.equal(message.split(settingsPath).length, 2, "the file is named once");
  assert.equal(lines.filter((line) => line.includes("vercel-ai-gateway")).length, 1);
  assert.ok(!message.includes(id), "the full digest is not shown");
  assert.ok(lines[3]!.endsWith(shownId(id)));
  assert.ok(id.startsWith(shownId(id).slice(0, -1)));
});

test("a declined, a cancelled or an unshowable form says so in the result's form", async () => {
  const cases: [Answer | undefined, string, string][] = [
    [() => ({ action: "decline" }), "declined", "confirmation_declined"],
    [() => ({ action: "cancel" }), "cancelled", "confirmation_declined"],
    [undefined, "unavailable", "confirmation_required"],
  ];
  for (const [answer, form, code] of cases) {
    useAttended();
    const { client } = await connect(answer);
    const done = await change(client);
    assert.equal(done["exitCode"], 8, form);
    assert.equal(done["error"].code, code, form);
    assert.equal(done["form"], form);
  }
  // A form submitted without confirming (approve false, candidate none) declines.
  assert.equal(formOutcome({ action: "accept" }, "confirmation_declined"), "declined");
  assert.equal(formOutcome(undefined, undefined), undefined);
  // Selecting an existing version writes nothing, so its form offers no final (#1193).
  const pick = (body: Doc) => ({ kind: "pick", id: "x", summary: "", details: {}, body }) as never;
  assert.equal(offersFinal(pick({ command: "pick", target: "t" })), true);
  assert.equal(offersFinal(pick({ command: "pick", target: "t", existingVersion: "a@1" })), false);
});

const script = fileURLToPath(new URL("./fixtures/script.ts", import.meta.url));
approve(script);

test("one pick form keeps a candidate and approves it: the record binds the candidate and the approval; final off leaves review pending", async () => {
  const world = await syntheticWorld();
  after(() => rm(world.dir, { recursive: true, force: true }));
  gitTarget(world.targetDir);
  approveProfile(world.profile, { targetDir: world.targetDir, profileDir: world.dir });
  const [spec, bible, profile] = ["spec.json", "BIBLE.md", "profile.json"].map((f) =>
    join(f === "BIBLE.md" ? world.bibleDir : world.dir, f),
  ) as [string, string, string];
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  let final = true;
  const { client, forms } = await connect(
    () => ({ action: "accept", content: { candidate: "c1", final } }),
    { target: world.targetDir, providerScript: script },
  );
  const runDirs: string[] = [];
  for (const round of [1, 2]) {
    const staged = await client.callTool({
      name: "stage",
      arguments: { spec, bible, profile, runs: world.runsDir, candidates: 2, round },
    });
    const doc = staged.structuredContent as Doc;
    assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
    runDirs.push(doc["runDir"] as string);
  }
  useAttended();
  for (const keep of [true, false]) {
    final = keep;
    forms.length = 0;
    const runDir = runDirs[keep ? 0 : 1]!;
    const run = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
    const picked = await client.callTool({
      name: "pick",
      arguments: { run: runDir, target: world.targetDir, candidate: "c1" },
    });
    const done = picked.structuredContent as Doc;
    assert.equal(done["exitCode"], 0, JSON.stringify(done["error"]));
    assert.equal(forms.length, 1, "one form records the pick and the approval");
    assert.ok("final" in (forms[0] as Doc)["requestedSchema"].properties);
    const record = done["confirmation"] as Doc;
    assert.equal(record["choice"], "c1");
    assert.equal(record["method"], "elicitation");
    assert.equal(record["approved"], keep);
    if (!keep) {
      assert.equal(done["approval"], undefined);
      assert.notEqual(done["library"].state, "approved");
      continue;
    }
    const approval = done["approval"] as Doc;
    assert.equal(approval["state"], "approved");
    const staged1 = run.candidates.find((c: Doc) => c.id === "c1").sha256;
    assert.equal(done["candidate"].sha256, staged1);
    assert.equal(approval["sha256"], done["library"].sha256);
    assert.equal(approval["annotation"]["action"], "approve");
    const file = (approval["files"] as string[]).find((f) => f.endsWith(".review.json"))!;
    const review = JSON.parse(await readFile(file, "utf8")) as { first: { items: Doc[] } };
    const approved = review.first.items.find((a) => a["ag:action"] === "approve")!;
    assert.deepEqual(approved["ag:confirmation"], {
      method: "elicitation",
      digest: record["digest"],
    });
    // A rejection after the approval stands. Picking the current candidate again approves it in
    // a new form; after a reject, that same pick reuses its stored confirmation, asks no form and
    // appends no approval over the reject.
    const repick = async () =>
      (
        await client.callTool({
          name: "pick",
          arguments: { run: runDir, target: world.targetDir, candidate: "c1" },
        })
      ).structuredContent as Doc;
    forms.length = 0;
    const second = await repick();
    assert.equal(second["exitCode"], 0, JSON.stringify(second["error"]));
    assert.equal(forms.length, 1);
    assert.equal(second["approval"]?.state, "approved");
    const card = (approval["files"] as string[]).find((f) => f.endsWith(".card.json")) ?? file;
    const rejected = await client.callTool({
      name: "review",
      arguments: { address: card, reject: "not this one" },
    });
    assert.equal((rejected.structuredContent as Doc)["exitCode"], 0);
    forms.length = 0;
    const redo = await repick();
    assert.equal(forms.length, 0);
    assert.equal(redo["error"]?.code, "plan_changed", JSON.stringify(redo));
    const after2 = JSON.parse(await readFile(file, "utf8")) as { first: { items: Doc[] } };
    assert.equal(after2.first.items.at(-1)!["ag:action"], "reject");
  }
});
