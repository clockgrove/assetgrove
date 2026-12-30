/** Tripo's USD price of a credit: asked once in the settings form, or left unset. */
import "../fixtures/env.ts";
import { git } from "../fixtures/git.ts";
import { resetSettings, settingsPath, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import type { ElicitResult } from "@modelcontextprotocol/client";
import { cli } from "../../src/testing/cli.ts";
import { settingsRequest } from "../../src/settings-write.ts";
import { connectMcp } from "../../src/testing/mcp.ts";

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;

const clients: Client[] = [];
after(async () => {
  await Promise.all(clients.map((c) => c.close()));
});

let formClient: Client | undefined;

/** Proposes a Tripo rate with no value; the form is answered with `content`. */
async function proposeRate(content: Record<string, unknown>): Promise<{ done: Doc; form: Doc }> {
  useAttended();
  let form: Doc = {};
  const client = (formClient ??= new Client(
    { name: "rate-test", version: "0" },
    {
      capabilities: { elicitation: { form: {} } },
      versionNegotiation: { mode: { pin: "2026-07-28" } },
    },
  ));
  client.setRequestHandler("elicitation/create", (request): ElicitResult => {
    form = request.params as unknown as Doc;
    return { action: "accept", content: content as Record<string, string | number | boolean> };
  });
  if (!clients.includes(client)) {
    await connectMcp(client);
    clients.push(client);
  }
  const result = await client.callTool({
    name: "settings_change",
    arguments: { rates: [{ provider: "tripo" }] },
  });
  return { done: result.structuredContent as Doc, form };
}

const stored = (): Doc => JSON.parse(readFileSync(settingsPath, "utf8")) as Doc;

test("a rate the person fills in the form is written with its confirmation", async () => {
  const { done, form } = await proposeRate({ rate1UsdPerCredit: 0.01 });
  assert.equal(done["exitCode"], 0, JSON.stringify(done["error"]));
  assert.deepEqual(done["written"], ["providers.tripo.usdPerCredit"]);
  const schema = form["requestedSchema"] as Doc;
  assert.equal(schema["properties"]["rate1UsdPerCredit"].default, undefined);
  assert.ok(!((schema["required"] ?? []) as string[]).includes("rate1UsdPerCredit"));
  assert.equal(stored()["providers"]["tripo"].usdPerCredit, 0.01);
  assert.equal(stored()["confirmedBy"]["providers.tripo.usdPerCredit"].method, "elicitation");
});

test("a rate left blank in the form is not written and stays unset", async () => {
  resetSettings();
  const { done } = await proposeRate({});
  assert.equal(done["exitCode"], 0, JSON.stringify(done["error"]));
  assert.deepEqual(done["written"], []);
  assert.deepEqual(
    (done["notWritten"] as Doc[]).map((n) => n["field"]),
    ["providers.tripo.usdPerCredit"],
  );
  assert.equal(stored()["providers"]["tripo"], undefined);
});

test("init's settings step lists a Tripo entry with no rate, and not one that has it or one with a default rate", async () => {
  const step = async (providers: Doc) => {
    writeSettings({
      providers: { scripted: { limit: { kind: "prepaid", usd: 100 } }, ...providers },
    });
    const dir = mkdtempSync(join(tmpdir(), "tripo-rate-"));
    git(dir, ["init", "-q"]);
    const args = ["init", "--directory", dir, "--profile-preset", "sprite-32"];
    args.push("--style-preset", "cozy-storybook", "--world", "Synthetic world", "--json");
    const result = await cli(args);
    assert.equal(result.code, 0, result.stderr);
    const steps = (JSON.parse(result.stdout) as Doc)["steps"] as Doc[];
    return steps.find((s) => s["id"] === "settings")!["rates"];
  };
  assert.deepEqual(await step({ tripo: {} }), ["tripo"]);
  assert.equal(await step({ tripo: { usdPerCredit: 0.01 } }), undefined);
  assert.equal(await step({ stability: {} }), undefined);
});

test("a rate for a provider whose adapter does not meter in credits is refused", async () => {
  resetSettings();
  useAttended();
  const client = new Client(
    { name: "rate-test", version: "0" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await connectMcp(client);
  clients.push(client);
  const result = await client.callTool({
    name: "settings_change",
    arguments: { rates: [{ provider: "openai", usdPerCredit: 0.01 }] },
  });
  assert.equal((result.structuredContent as Doc)["exitCode"], 2);
  assert.equal(stored()["providers"]?.["openai"], undefined);
});

test("the confirmation shows the exact rate the person authorizes", () => {
  const request = settingsRequest(settingsPath, {
    rates: [{ provider: "tripo", usdPerCredit: 0.014 }],
  });
  assert.equal(request.details["providers.tripo.usdPerCredit"], "$0.014 per credit");
});
