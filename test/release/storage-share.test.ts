import "../fixtures/temporary-cwd.ts";
import { stateDir, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { memoryAdapter } from "@clockgrove/grovestore";
import { useStoreAdapters } from "../../src/testing/storage.ts";
import { Client } from "@modelcontextprotocol/client";
import { confirmCommand } from "../../src/commands/confirm.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { storageShareCommand } from "../../src/commands/storage-share.ts";
import type { ConfirmPort } from "../../src/confirm/prompt.ts";
import { loadSettings } from "../../src/settings.ts";
import { cli } from "../../src/testing/cli.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { sha, target } from "../fixtures/storage-target.ts";

test("CLI and MCP share the confirmed private version, capped by the credential and logged without URLs", async (t) => {
  const library = await target("no");
  await library.handOff();
  const bytes = await readFile(join(library.root, "assets", "fern-idle.png"));
  const key = "/bucket/media/sha256/" + sha(bytes);
  const requests: string[] = [];
  let headDelay = 0;
  const server = createServer((request, response) => {
    if (headDelay && request.method === "HEAD") t.mock.timers.tick(headDelay);
    requests.push(request.method + " " + request.url);
    response.writeHead(request.method === "HEAD" && request.url === key ? 200 : 404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const uri = `s3://bucket/media?endpoint=http://127.0.0.1:${addr.port}&forcePathStyle=true`;
  const expires = Date.now() + 300000;
  const until = new Date(expires + 60000).toISOString();
  const env = {
    id: "LINK_ID",
    secret: "LINK_SECRET",
    sessionToken: "LINK_TOKEN",
    expiresAt: "LINK_EXPIRY",
  };
  Object.assign(process.env, {
    LINK_ID: "synthetic",
    LINK_SECRET: randomUUID(),
    LINK_TOKEN: randomUUID(),
    LINK_EXPIRY: new Date(expires).toISOString(),
  });
  t.after(() => {
    for (const name of Object.values(env)) delete process.env[name];
  });
  writeSettings({
    delegation: { by: "dev:example", scopes: ["pick", "spend", "command"] },
    storage: { store: { use: "review" }, stores: { review: { uri, auth: { kind: "keys", env } } } },
  });
  const asset = "fern-idle";
  const args = ["storage", "share", asset, "--target", library.root, "--until", until, "--json"];
  const pending = await cli(args);
  assert.equal(pending.code, 8, pending.stdout);
  assert.equal(JSON.parse(pending.stdout).error.code, "confirmation_required");
  assert.deepEqual(requests, []);
  const client = new Client(
    { name: "share-test", version: "0" },
    { capabilities: { elicitation: { form: {} } } },
  );
  const forms: string[] = [];
  client.setRequestHandler("elicitation/create", async (request) => {
    forms.push(request.params.message);
    return { action: "accept", content: { approve: true } };
  });
  await connectMcp(client, { target: library.root });
  t.after(() => client.close());
  const answer = await client.callTool({
    name: "storage_share",
    arguments: { asset, target: library.root, until },
  });
  const link = answer.structuredContent as Record<string, unknown>;
  assert.equal(link["ok"], true, JSON.stringify(link["error"]));
  assert.equal(forms.length, 1);
  for (const field of [asset, link["version"], "private", uri, bytes.length, until])
    assert.ok(forms[0]!.includes(String(field)), forms[0]);
  const issued = JSON.parse((await cli(args)).stdout);
  assert.deepEqual(requests, ["HEAD " + key, "HEAD " + key]);
  for (const result of [link, issued]) {
    const url = new URL(result.url);
    assert.equal(url.pathname, key);
    assert.equal(url.searchParams.get("X-Amz-Security-Token"), process.env["LINK_TOKEN"]);
    assert.equal(url.searchParams.get("X-Amz-Signature")?.length, 64);
    assert.equal(result.limitedBy, "credential");
    assert.ok(
      Math.abs(expires - Date.parse(result.expiresAt)) < 1000 &&
        Date.parse(result.expiresAt) <= expires,
    );
  }
  const path = join(stateDir, "storage", "shares.jsonl");
  const log = await readFile(path, "utf8");
  assert.ok(!log.includes("X-Amz-") && !log.includes(process.env["LINK_TOKEN"]!));
  await writeFile(path, log.replaceAll("\n", "\r\n"));
  const list = async () =>
    (await storageShareCommand.run({ list: true }, { settings: loadSettings(), log: () => {} }))
      .fields["links"];
  const records = log
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.ok(records.every((record) => !("url" in record)));
  assert.deepEqual(
    records.map((r) => r["expiresAt"]),
    [link["expiresAt"], issued.expiresAt],
  );
  assert.deepEqual((await library.run(["storage", "share", "--list"]))["links"], records);
  t.mock.timers.enable({ apis: ["Date"], now: expires });
  assert.deepEqual(await list(), []);

  await t.test("a slow object check cannot extend the confirmed expiry", async () => {
    process.env["LINK_EXPIRY"] = new Date(expires + 120000).toISOString();
    headDelay = 5000;
    const delayed = JSON.parse((await cli(args)).stdout);
    assert.equal(delayed.expiresAt, until);
    assert.equal(delayed.limitedBy, undefined);
    assert.equal(new URL(delayed.url).searchParams.get("X-Amz-Expires"), "55");
    const live = (await list()) as Record<string, unknown>[];
    assert.equal(live.length, 1);
    assert.equal(live[0]?.["expiresAt"], until);
    assert.equal(live[0]?.["limitedBy"], undefined);
    t.mock.timers.tick(55000);
    assert.deepEqual(await list(), []);
  });
});

async function privateShare(prefix = "media") {
  const library = await target("no");
  await library.handOff();
  const uri = `s3://bucket/${prefix}?endpoint=http://127.0.0.1:1&forcePathStyle=true`;
  const auth = { kind: "keys", env: { id: "LINK_ID", secret: "LINK_SECRET" } };
  writeSettings({ storage: { store: { use: "review" }, stores: { review: { uri, auth } } } });
  const args = {
    asset: "fern-idle",
    target: library.root,
    until: new Date(Date.now() + 60000).toISOString(),
  };
  const context = (prompt: ConfirmPort) => ({ settings: loadSettings(), log: () => {}, prompt });
  const share = (prompt: ConfirmPort) => runCommand(storageShareCommand, args, context(prompt));
  return { library, uri, args, context, share };
}

test("sharing refuses a level changed to local during confirmation", async () => {
  const { library, args, share } = await privateShare();
  let changed = false;
  const result = await share({
    method: "tty",
    async confirm() {
      const set = await library.run(["storage", "set", args.asset, "--level", "local"]);
      assert.equal(set.error, undefined);
      changed = true;
      return true;
    },
  });
  assert.equal(changed, true);
  assert.equal(result.error?.code, "invalid_input");
});

test("sharing rejects a projected version inconsistent with review history", async () => {
  const { library, args } = await privateShare();
  const path = join(library.root, "assets", "fern-idle.md");
  await writeFile(path, (await readFile(path, "utf8")).replace("version: 1", "version: 7"));
  assert.equal((await library.card())["version"], 7);
  const result = await library.run(["storage", "share", args.asset, "--until", args.until]);
  assert.equal(result.error?.code, "invalid_input");
});

test("oversized share forms leave a complete pending terminal confirmation", async () => {
  const { uri, args, context, share } = await privateShare("a".repeat(400));
  const argv = ["storage", "share", args.asset, "--target", args.target];
  const pending = await cli([...argv, "--until", args.until, "--json"]);
  assert.equal(pending.code, 8);
  const { error } = JSON.parse(pending.stdout);
  assert.equal(error.code, "confirmation_required");
  const form = await share({
    method: "elicitation",
    confirm: async () => assert.fail("incomplete form"),
  });
  assert.equal(form.error?.code, "confirmation_required");
  const confirmed = await runCommand(
    confirmCommand,
    { id: error.confirmation.id },
    context({
      method: "tty",
      async confirm(request) {
        for (const field of [uri, args.until, args.asset])
          assert.ok(request.lines?.some((line) => line.includes(field)));
        return true;
      },
    }),
  );
  assert.equal(confirmed.exitCode, 0, JSON.stringify(confirmed.error));
});

for (const uri of ["az://account/container", " gs://bucket/media"]) {
  test(`cloud ${uri.trim()} review links require confirmation and respect the signing limit`, async (t) => {
    const { share, args } = await privateShare();
    const review = { uri, auth: { kind: "identity" } };
    writeSettings({ storage: { store: { use: "review" }, stores: { review } } });
    let signed = 0;
    const url = "https://example.test/review";
    t.after(
      useStoreAdapters([
        {
          scheme: uri.trim().slice(0, 2),
          async open(address, ctx) {
            return {
              ...(await memoryAdapter.open(address, ctx)),
              async share() {
                signed++;
                return { url, expiresAt: new Date(args.until), expiresInS: 60 };
              },
            };
          },
        },
      ]),
    );
    const accept: ConfirmPort = { method: "tty", confirm: async () => true };
    args.until = new Date(
      Date.now() + (uri.startsWith("az") ? 604810 : 43210) * 1000,
    ).toISOString();
    assert.equal((await share(accept)).error?.code, "invalid_input");
    args.until = new Date(Date.now() + 60000).toISOString();
    await share({ ...accept, confirm: async () => false });
    assert.equal(signed, 0);
    const issued = await share(accept);
    assert.equal(issued.fields["url"], url, issued.error?.message);
    assert.equal(signed, 1);
  });
}

test("cloud identity signing budgets a slow lookup and withholds a late retry", async (t) => {
  const { share, args } = await privateShare();
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(args.until) - 60000 });
  const review = { uri: "az://account/container", auth: { kind: "identity" } };
  writeSettings({ storage: { store: { use: "review" }, stores: { review } } });
  const lifetimes: number[] = [];
  t.after(
    useStoreAdapters([
      {
        scheme: "az",
        async open(address, ctx) {
          return {
            ...(await memoryAdapter.open(address, ctx)),
            async share(_hash, { expiresInS }) {
              lifetimes.push(expiresInS);
              t.mock.timers.tick(lifetimes.length === 4 ? 5000 : 2500);
              return {
                url: "https://example.test/review",
                expiresAt: new Date(Date.now() + expiresInS * 1000),
                expiresInS,
              };
            },
          };
        },
      },
    ]),
  );
  const accept: ConfirmPort = { method: "tty", confirm: async () => true };
  assert.equal((await share(accept)).fields["expiresAt"], args.until);
  assert.deepEqual(lifetimes, [60, 55]);
  assert.equal((await share(accept)).error?.code, "storage_failed");
  assert.deepEqual(lifetimes, [60, 55, 55, 50]);
});
