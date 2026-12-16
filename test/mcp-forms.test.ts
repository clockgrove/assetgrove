/**
 * A confirmation form as a phone shows it, and how it ended (issue #1071): the message reads in a
 * narrow plain-text card, and every tool result says whether the person accepted, declined or
 * cancelled the form, or that none could be shown.
 */
import "./fixtures/env.ts";
import { settingsPath, useAttended } from "./fixtures/env.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import type { ElicitRequest, ElicitResult } from "@modelcontextprotocol/client";
import { formOutcome } from "../src/confirm/mcp.ts";
import { shownId } from "../src/confirm/prompt.ts";
import { connectMcp } from "../src/testing/mcp.ts";

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;
type Form = ElicitRequest["params"];
type Answer = (form: Form) => ElicitResult;

const clients: Client[] = [];
after(async () => {
  await Promise.all(clients.map((c) => c.close()));
});

/** The in-process server; with `answer` the client declares form elicitation and answers so. */
async function connect(answer?: Answer): Promise<{ client: Client; forms: Form[] }> {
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
  await connectMcp(client);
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
});
