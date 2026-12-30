import "../fixtures/temporary-cwd.ts";
import { settingsPath, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { commands } from "../../src/commands/registry.ts";
import { parseCommandLine, runCommand } from "../../src/commands/runner.ts";
import type { ConfirmPort } from "../../src/confirm/prompt.ts";
import { loadSettings } from "../../src/settings.ts";
import { archiveTarget, storeCredentialSource } from "../../src/storage.ts";
import { connectMcp } from "../../src/testing/mcp.ts";

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;

const AUTH = { kind: "keys", env: { id: "ART_KEY_ID", secret: "ART_KEY_SECRET" } };
const STORE = { name: "art", uri: "s3://bucket/media", access: "read", auth: AUTH };
const bytes = (): string => readFileSync(settingsPath, "utf8");

const run = (name: string, argv: string[], prompt?: ConfirmPort) => {
  const command = commands.find((c) => c.name === name)!;
  const ctx = { settings: loadSettings(), log: () => {}, ...(prompt && { prompt }) };
  return runCommand(command, parseCommandLine(command, argv).args, ctx);
};
const flags = (store: Doc, use = "art") => [
  "--store",
  `${store["name"]}=${JSON.stringify({ ...store, name: undefined })}`,
  "--use-store",
  use,
];

test("an agent's store change is refused and the file is untouched, delegated or not, headless or attended without a form", async () => {
  for (const attended of [false, true]) {
    writeSettings({ delegation: { by: "dev:example", scopes: ["pick", "spend", "command"] } });
    if (attended) useAttended();
    const before = bytes();
    const asked = await run("settings change", flags(STORE));
    assert.equal(asked.exitCode, 8, JSON.stringify(asked.error));
    assert.equal(asked.error?.code, "confirmation_required");
    assert.equal(bytes(), before);
  }
});

test("a person's form writes the store whole and the choice, each with a confirmedBy entry, showing the address without its password", async () => {
  useAttended();
  const forms: Doc[] = [];
  const client = new Client(
    { name: "stores-test", version: "0" },
    {
      capabilities: { elicitation: { form: {} } },
      versionNegotiation: { mode: { pin: "2026-07-28" } },
    },
  );
  client.setRequestHandler("elicitation/create", (request) => {
    forms.push(request.params);
    return { action: "accept", content: {} };
  });
  await connectMcp(client);
  const git = {
    name: "mirror",
    uri: "git:https://user:hunter2@example.com/a.git",
    auth: { kind: "git" },
  };
  const result = await client.callTool({
    name: "settings_change",
    arguments: { stores: [STORE, git], useStore: "art" },
  });
  await client.close();
  const doc = result.structuredContent as Doc;
  assert.equal(doc["exitCode"], 0, JSON.stringify(doc["error"]));
  const message = forms[0]!["message"];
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
  const yes: ConfirmPort = { method: "tty", confirm: async () => true };
  const confirm = async () => {
    const asked = await run("settings change", flags(STORE));
    assert.equal(asked.exitCode, 8);
    return run("confirm", [(asked.error!.confirmation as Doc)["id"]], yes);
  };
  const done = await confirm();
  assert.equal(done.exitCode, 0, JSON.stringify(done.error));
  const written = JSON.parse(bytes()) as Doc;
  assert.equal(written["storage"].stores.art.uri, STORE.uri);
  assert.equal(written["confirmedBy"]["storage.store"].method, "terminal");
  assert.deepEqual((await confirm()).fields["unchanged"], ["storage.stores.art", "storage.store"]);
});

test("a store without auth, a scheme's wrong auth, a bad name and an unknown useStore exit 2 before asking", async () => {
  useAttended();
  const before = bytes();
  let asked = 0;
  const prompt: ConfirmPort = { method: "tty", confirm: async () => !!++asked };
  for (const argv of [
    flags({ name: "art", uri: "s3://bucket/media" }),
    flags({ ...STORE, auth: { kind: "none" } }),
    flags({ ...STORE, name: "a b" }),
    flags(STORE, "nowhere"),
    // A form could not show this store whole: it is refused rather than accepted unseen.
    flags({ ...STORE, uri: `s3://bucket/${"long/".repeat(100)}media` }),
  ]) {
    const result = await run("settings change", argv, prompt);
    assert.equal(result.exitCode, 2, argv.join(" "));
    assert.equal(result.error?.code, "invalid_input");
  }
  assert.deepEqual([asked, bytes()], [0, before]);
});

test("a confirmed store passes its named expiry to the signing credential source", async () => {
  useAttended();
  const auth = { ...AUTH, env: { ...AUTH.env, expiresAt: "ART_EXPIRY" } };
  const asked = await run("settings change", flags({ ...STORE, auth }));
  assert.equal(asked.exitCode, 8);
  const done = await run("confirm", [(asked.error!.confirmation as Doc)["id"]], {
    method: "tty",
    confirm: async () => true,
  });
  assert.equal(done.exitCode, 0);
  const saved = loadSettings().storage!.stores["art"]!.auth;
  assert.equal(saved.kind, "keys");
  const env = {
    ART_KEY_ID: "id",
    ART_KEY_SECRET: "synthetic",
    ART_EXPIRY: "2030-01-02T03:04:05+02:00",
  };
  const source = storeCredentialSource("art", saved, env);
  const resolve = () =>
    source.resolve({ scheme: "s3", uri: STORE.uri, accepts: ["key"], operations: ["share"] });
  const answer = await resolve();
  assert.equal(answer?.kind, "key");
  assert.equal(answer.expiresAt?.toISOString(), "2030-01-02T01:04:05.000Z");
  env.ART_EXPIRY = "2030-01-02T03:04:05";
  await assert.rejects(resolve(), { kind: "invalid_input" });
});

test("public store identities cannot name GitHub or provider secrets", () => {
  const providers = { scripted: { keyEnv: "CUSTOM_KEY" } };
  for (const clientEmail of ["ASSETGROVE_GITHUB_TOKEN", "OPENAI_API_KEY", "CUSTOM_KEY"]) {
    const env = { clientEmail, privateKey: "PRIVATE", projectId: "PROJECT" };
    const art = { uri: "gs://bucket/art", auth: { kind: "serviceAccount", env } };
    writeSettings({ providers, storage: { stores: { art } } });
    assert.throws(() => loadSettings(), { code: "settings_invalid" });
  }
});

test("settings reject shared or nested runs and library roots, including aliases", () => {
  const root = pathToFileURL(settingsPath + ".media").href;
  const file = (uri: string) => ({ uri, auth: { kind: "local" } });
  const s3 = (uri: string) => ({ uri, auth: AUTH });
  const cloud = (uri: string) => ({ uri, auth: { kind: "identity" } });
  const google = "endpoint=https://storage.googleapis.com";
  const runs = { use: "archive" };
  for (const [library, archive] of [
    [cloud("az://account/container/art/sub"), cloud("az://account/container/%61rt")],
    [cloud("gs://bucket/art"), cloud("gs://bucket/art/sub")],
    [s3(`s3://bucket/art?${google}&forcePathStyle=true`), cloud("gs://bucket/art")],
    [cloud("gs://bucket/art"), s3(`s3://bucket/%61rt/sub?${google}`)],
    [cloud("gs://bucket/art"), s3(`s3://bucket/sub?${google}/art`)],
    [file(root), file(root + "/")],
    [file(root), file(root + "/sub")],
    [s3("s3://bucket/art"), s3("s3://bucket/%61rt/?region=auto")],
    [s3("s3://bucket/art/sub"), s3("s3://bucket/art")],
  ]) {
    writeSettings({ storage: { store: { use: "library" }, runs, stores: { library, archive } } });
    assert.throws(() => loadSettings(), { code: "settings_invalid" });
  }
  writeSettings({ storage: { store: runs, runs, stores: { archive: s3("s3://bucket") } } });
  assert.throws(() => loadSettings(), { code: "settings_invalid" });
  writeSettings({
    storage: {
      store: { use: "library" },
      runs,
      stores: { library: s3("s3://bucket/art"), archive: s3("s3://bucket/art-runs") },
    },
  });
  assert.deepEqual(loadSettings().storage?.runs, runs);
});

test("settings reject HTTPS library aliases of S3 archive endpoints", () => {
  const endpoint = "endpoint=https://objects.example.test";
  function configure(hostPath: string, query: string) {
    writeSettings({
      storage: {
        store: { use: "library" },
        runs: { use: "archive" },
        stores: {
          library: { uri: "https://" + hostPath, auth: { kind: "none" }, access: "read" },
          archive: {
            uri: "s3://art/private?" + query,
            auth: AUTH,
          },
        },
      },
    });
  }
  configure("objects.example.test/art/private", endpoint + "&forcePathStyle=true");
  assert.throws(() => loadSettings(), { code: "settings_invalid" });
  configure("art.objects.example.test/base/%70rivate/media", endpoint + "/base/");
  assert.throws(() => loadSettings(), { code: "settings_invalid" });
  configure("art.s3.us-west-2.amazonaws.com/private", "region=us-west-2");
  assert.throws(() => loadSettings(), { code: "settings_invalid" });
  configure("s3.amazonaws.com/art/private/sub", "forcePathStyle=true");
  assert.throws(() => loadSettings(), { code: "settings_invalid" });
  configure("art.s3.us-west-2.amazonaws.com/private-library", "region=us-west-2");
  assert.deepEqual(loadSettings().storage?.runs, { use: "archive" });
  configure("objects.example.test/art/private-library", endpoint + "&forcePathStyle=true");
  assert.deepEqual(loadSettings().storage?.runs, { use: "archive" });
});

const archive = { uri: "s3://art/runs", auth: AUTH };
const automatic = ["--runs-archive", "automatic"];
const yes: ConfirmPort = { method: "tty", confirm: async () => true };

test("only a confirmed settings change enables automatic uploads to the selected runs store", async () => {
  writeSettings({ storage: { runs: { use: "archive" }, stores: { archive } } });
  const before = bytes();
  assert.equal((await run("settings change", automatic, yes)).exitCode, 8);
  assert.equal(bytes(), before);
  useAttended();
  const asked = await run("settings change", automatic);
  assert.equal(asked.exitCode, 8, JSON.stringify(asked.error));
  assert.equal(loadSettings().storage?.runs?.archive, undefined);
  const done = await run("confirm", [(asked.error!.confirmation as Doc)["id"]], yes);
  assert.equal(done.exitCode, 0, JSON.stringify(done.error));
  assert.deepEqual(done.fields["written"], ["storage.runs.archive"]);
  assert.equal(loadSettings().storage?.runs?.archive, "automatic");
  for (const replacement of [
    { ...archive, access: "read" },
    { ...archive, uri: "s3://another/runs" },
  ]) {
    const changed = await run("settings change", [
      "--store",
      `archive=${JSON.stringify(replacement)}`,
    ]);
    assert.equal(changed.error?.code, "invalid_input");
  }
  const saved = JSON.parse(bytes());
  saved.storage.stores.archive.uri = "s3://another/runs";
  writeSettings(saved);
  assert.throws(() => loadSettings(), { code: "settings_invalid" });
});

test("a forged confirmation in settings cannot authorize automatic uploads", () => {
  writeSettings({
    storage: { runs: { use: "archive", archive: "automatic" }, stores: { archive } },
    confirmedBy: {
      "storage.runs.archive": {
        method: "terminal",
        at: "2000-01-01T00:00:00.000Z",
        archiveTarget: archiveTarget("archive", archive.uri),
      },
    },
  });
  assert.throws(() => loadSettings(), { code: "settings_invalid" });
});

test("automatic archiving rejects a hand edit or a read-only destination", async () => {
  writeSettings({
    storage: { runs: { use: "archive", archive: "automatic" }, stores: { archive } },
  });
  assert.throws(() => loadSettings(), { code: "settings_invalid" });
  writeSettings({
    storage: {
      runs: { use: "archive", archive: "explicit" },
      stores: { archive: { ...archive, access: "read" } },
    },
  });
  useAttended();
  assert.equal((await run("settings change", automatic, yes)).error?.code, "invalid_input");
  assert.equal(loadSettings().storage?.runs?.archive, "explicit");
});
