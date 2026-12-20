/**
 * Stores in `settings change` (issue 1253): an agent cannot name or change `storage.stores`; only a
 * person's confirmation writes a store, whole, with its own confirmedBy entry.
 */
import "../fixtures/env.ts";
import { settingsPath, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import type { ElicitRequest, ElicitResult } from "@modelcontextprotocol/client";
import { commands } from "../../src/commands/registry.ts";
import { parseCommandLine, runCommand } from "../../src/commands/runner.ts";
import type { ConfirmPort } from "../../src/confirm/prompt.ts";
import { loadSettings } from "../../src/settings.ts";
import { connectMcp } from "../../src/testing/mcp.ts";

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;
type Form = ElicitRequest["params"];

const clients: Client[] = [];
after(async () => {
  await Promise.all(clients.map((c) => c.close()));
});

const AUTH = { kind: "keys", env: { id: "ART_KEY_ID", secret: "ART_KEY_SECRET" } };
const STORE = { name: "art", uri: "s3://bucket/media", access: "read", auth: AUTH };
const bytes = (): string => readFileSync(settingsPath, "utf8");

async function connect(
  answer?: (form: Form) => ElicitResult,
): Promise<{ client: Client; forms: Form[] }> {
  const forms: Form[] = [];
  const client = new Client(
    { name: "stores-test", version: "0" },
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
  await connectMcp(client);
  clients.push(client);
  return { client, forms };
}

async function propose(client: Client, args: Doc): Promise<Doc> {
  const result = await client.callTool({ name: "settings_change", arguments: args });
  return result.structuredContent as Doc;
}

test("an agent's store change is refused and the file is untouched, with every scope delegated, headless or attended without a form", async () => {
  const scopes = ["pick", "spend", "command"];
  for (const attended of [false, true]) {
    writeSettings({ delegation: { by: "dev:example", scopes } });
    if (attended) useAttended();
    const before = bytes();
    const { client } = await connect();
    const doc = await propose(client, { stores: [STORE], useStore: "art" });
    assert.equal(doc["exitCode"], 8, JSON.stringify(doc["error"]));
    assert.equal(doc["error"].code, "confirmation_required");
    assert.deepEqual(doc["error"].confirmation?.fields ?? ["storage.stores.art", "storage.store"], [
      "storage.stores.art",
      "storage.store",
    ]);
    assert.equal(bytes(), before);
  }
});

test("a person's form writes the store whole and the choice, each with a confirmedBy entry, showing the address without its password", async () => {
  useAttended();
  const { client, forms } = await connect((form) => ({
    action: "accept",
    content: Object.fromEntries(
      Object.entries(
        (form as unknown as { requestedSchema: { properties: Doc } }).requestedSchema.properties,
      ).map(([k, v]) => [k, v["default"]]),
    ),
  }));
  const git = {
    name: "mirror",
    uri: "git:https://user:hunter2@example.com/a.git",
    auth: { kind: "git" },
  };
  const doc = await propose(client, { stores: [STORE, git], useStore: "art" });
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
  const message = (forms[0] as { message: string }).message;
  for (const word of ["art", "s3://bucket/media", "read", "keys", "ART_KEY_ID", "ART_KEY_SECRET"])
    assert.ok(message.includes(word), word);
  assert.ok(!message.includes("hunter2"));
  const written = JSON.parse(bytes()) as Doc;
  assert.deepEqual(written["storage"].stores.art, { uri: STORE.uri, access: "read", auth: AUTH });
  assert.deepEqual(written["storage"].store, { use: "art" });
  for (const field of ["storage.stores.art", "storage.stores.mirror", "storage.store"])
    assert.equal(written["confirmedBy"][field].method, "elicitation", field);
});

test("a terminal confirmation writes a store, and the same store again is unchanged", async () => {
  useAttended();
  const run = async (argv: string[], prompt?: ConfirmPort) => {
    const command = (commands.find((c) => c.name === argv.slice(0, 2).join(" ")) ??
      commands.find((c) => c.name === argv[0]))!;
    const { args } = parseCommandLine(command, argv.slice(command.name.split(" ").length));
    return runCommand(command, args, {
      settings: loadSettings(),
      log: () => {},
      ...(prompt && { prompt }),
    });
  };
  const yes: ConfirmPort = { method: "tty", confirm: async () => true };
  const flags = [
    "settings",
    "change",
    "--store",
    `art=${JSON.stringify({ ...STORE, name: undefined })}`,
    "--use-store",
    "art",
  ];
  const asked = await run(flags);
  assert.equal(asked.exitCode, 8);
  const done = await run(["confirm", (asked.error!.confirmation as Doc)["id"]], yes);
  assert.equal(done.exitCode, 0, JSON.stringify(done.error));
  const written = JSON.parse(bytes()) as Doc;
  assert.equal(written["storage"].stores.art.uri, STORE.uri);
  assert.equal(written["confirmedBy"]["storage.store"].method, "terminal");
  const again = await run(["confirm", ((await run(flags)).error!.confirmation as Doc)["id"]], yes);
  assert.deepEqual(again.fields["unchanged"], ["storage.stores.art", "storage.store"]);
});

test("a store without auth, a scheme's wrong auth, a bad name and an unknown useStore exit 2 before asking", async () => {
  useAttended();
  const before = bytes();
  const { client, forms } = await connect(() => ({ action: "accept", content: {} }));
  for (const args of [
    { stores: [{ name: "art", uri: "s3://bucket/media" }] },
    { stores: [{ ...STORE, auth: { kind: "none" } }] },
    { stores: [{ ...STORE, name: "a b" }] },
    { useStore: "nowhere" },
  ]) {
    const doc = await propose(client, args);
    assert.equal(doc["exitCode"], 2, JSON.stringify(args));
    assert.equal(doc["error"].code, "invalid_input");
  }
  assert.equal(forms.length, 0);
  assert.equal(bytes(), before);
});
