// suite: contract
/**
 * `doctor` before init: every prerequisite in one list, without a profile, through the
 * CLI and the MCP tool; packs that cannot load reported, not refused; nothing spent.
 */
import "./fixtures/env.ts";
import { SCRIPTED_LIMIT, settingsPath, writeSettings } from "./fixtures/env.ts";
import { bareGitTarget, git, gitTarget } from "./fixtures/git.ts";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { loadExtensions } from "../src/extensions/registry.ts";
import { keyFix } from "../src/commands/doctor.ts";
import { HARNESSES, keyRecipe } from "../src/keys.ts";
import {
  checkPrerequisites,
  nodePrerequisite,
  platformName,
  readiness,
} from "../src/prerequisites.ts";
import type { Prerequisite } from "../src/prerequisites.ts";
import { installLfsHooks } from "../src/gitlfs.ts";
import { shellWord } from "../src/bible-edit.ts";
import { loadSettings } from "../src/settings.ts";
import { cli } from "../src/testing/index.ts";
import { connectMcp } from "../src/testing/mcp.ts";
import { syntheticProfile } from "./fixtures/synthetic.ts";

const fixture = fileURLToPath(new URL("./fixtures/extension-package", import.meta.url));

const temp = async (prefix: string) => mkdtemp(join(realpathSync(tmpdir()), prefix));
const byId = (list: Prerequisite[], id: string) => list.find((p) => p.id === id);

function assertShape(list: Prerequisite[]): void {
  for (const p of list) {
    assert.deepEqual(Object.keys(p).sort(), ["blocks", "detail", "fix", "id", "status"]);
    assert.ok(["ok", "missing", "unsupported"].includes(p.status), p.id);
    assert.equal(p.fix === null, p.status === "ok", p.id);
  }
}

/** A project with the fixture pack installed as `name`, its entry replaced by `entry` if given. */
async function packProject(name: string, entry?: string): Promise<string> {
  const dir = await temp("assetgrove-doctor-pack-");
  const pkg = join(dir, "node_modules", name);
  cpSync(fixture, pkg, { recursive: true, filter: (src) => !src.endsWith(".marker") });
  const manifest = JSON.parse(await readFile(join(pkg, "package.json"), "utf8"));
  await writeFile(join(pkg, "package.json"), JSON.stringify({ ...manifest, name }));
  if (entry !== undefined) await writeFile(join(pkg, "index.js"), entry);
  return dir;
}

test("a Node older than the engines minimum is unsupported with the install fix; the minimum itself is ok", () => {
  const old = nodePrerequisite("23.11.0", ">=24");
  assert.equal(old.status, "unsupported");
  assert.equal(old.blocks, "now");
  assert.equal(old.fix, "install Node 24 or later");
  const current = nodePrerequisite("24.0.0", ">=24");
  assert.equal(current.status, "ok");
  assert.equal(current.fix, null);
});

test("readiness: an unsupported now prerequisite blocks, and a shared multi-step fix is listed once in order", () => {
  const lfsFix =
    "install Git LFS (https://git-lfs.com), then run git lfs install in the repository";
  const p = (id: string, status: Prerequisite["status"], blocks: string, fix: string | null) =>
    ({ id, status, blocks, detail: id, fix }) satisfies Prerequisite;
  assert.deepEqual(
    readiness([
      p("git-repository", "ok", "now", null),
      p("git-lfs", "missing", "now", lfsFix),
      p("git-lfs-hooks", "missing", "now", lfsFix),
      p("node", "unsupported", "now", "install Node 24 or later"),
      p("pack:@x/y", "unsupported", "pack:@x/y", "use a supported platform"),
      p("provider-key:hosted", "ok", "provider:hosted", null),
    ]),
    {
      ready: {
        now: false,
        blocking: ["git-lfs", "git-lfs-hooks", "node"],
        fixes: [
          "install Git LFS (https://git-lfs.com)",
          "run git lfs install in the repository",
          "install Node 24 or later",
        ],
      },
      later: [{ id: "pack:@x/y", blocks: "pack:@x/y", fix: "use a supported platform" }],
    },
  );
  assert.equal(
    readiness([p("node", "unsupported", "now", "install Node 24 or later")]).ready.now,
    false,
  );
});

test("doctor without a profile lists every prerequisite; a fresh repository's missing LFS hooks block only a push", async () => {
  const dir = bareGitTarget(await temp("assetgrove-doctor-fresh-"));
  const r = await cli(["doctor", "--target", dir, "--offline", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const doc = JSON.parse(r.stdout);
  assert.equal(doc.findings, undefined);
  assert.deepEqual(doc.ready, { now: true, blocking: [], fixes: [] });
  const list = doc.prerequisites as Prerequisite[];
  assertShape(list);
  assert.deepEqual(
    list.slice(0, 5).map((p) => p.id),
    ["git-repository", "git-lfs", "git-lfs-hooks", "git", "node"],
  );
  assert.equal(byId(list, "git-repository")!.status, "ok");
  assert.equal(byId(list, "node")!.status, "ok");
  const hooks = byId(list, "git-lfs-hooks")!;
  assert.deepEqual([hooks.status, hooks.blocks], ["missing", "push"]);

  const bare = await temp("assetgrove-doctor-norepo-");
  const none = JSON.parse((await cli(["doctor", "--target", bare, "--offline", "--json"])).stdout);
  const repo = byId(none.prerequisites, "git-repository")!;
  assert.deepEqual([repo.status, repo.blocks, repo.fix], ["missing", "now", "git init"]);
  assert.equal(none.ready.now, false);
  assert.deepEqual(none.ready.blocking, ["git-repository"]);
  assert.equal(none.ready.fixes[0], "git init");
  assert.equal(new Set(none.ready.fixes).size, none.ready.fixes.length);

  const text = await cli(["doctor", "--target", bare, "--offline"]);
  const first = text.stdout.split("\n")[0]!;
  assert.ok(first.includes("git-repository"), first);
  assert.ok(first.includes("git init"), first);
});

test("missing Git LFS hooks block only a push, and doctor's printed fix sets them", async (t) => {
  const dir = bareGitTarget(await temp("assetgrove-doctor-hooks-"));
  const settings = loadSettings();
  const check = () => checkPrerequisites({ targetDir: dir, settings, offline: true });
  const before = await check();
  if (byId(before, "git-lfs")!.status !== "ok") return t.skip("git lfs is not available");
  assert.deepEqual(
    [byId(before, "git-lfs-hooks")!.status, byId(before, "git-lfs-hooks")!.blocks],
    ["missing", "push"],
  );
  const { ready, later } = readiness(before);
  assert.equal(ready.now, true);
  const fix = later.find((l) => l.id === "git-lfs-hooks")!.fix!;
  assert.equal(fix, `assetgrove init --directory ${shellWord(dir)} --lfs-hooks`);
  // Run as printed, from another directory: the fix names its target.
  const argv = ["init", "--directory", dir, "--lfs-hooks"];
  const r = await cli([...argv, "--json"], { cwd: await temp("assetgrove-doctor-elsewhere-") });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const step = JSON.parse(r.stdout).steps.find((s: { id: string }) => s.id === "git-lfs-install");
  assert.equal(step.status, "done");
  assert.equal(byId(await check(), "git-lfs-hooks")!.status, "ok");
});

test("with everything needed now in place doctor exits 0 and its output starts with the list", async () => {
  const dir = bareGitTarget(await temp("assetgrove-doctor-ready-"));
  git(dir, ["lfs", "install", "--local"]);
  const r = await cli(["doctor", "--target", dir, "--offline", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).ready, { now: true, blocking: [], fixes: [] });
  const text = await cli(["doctor", "--target", dir, "--offline"]);
  assert.equal(text.code, 0, text.stderr);
  assert.ok(text.stdout.startsWith("git-repository"), text.stdout);
});

test("doctor with a profile returns today's findings and errors as well", async () => {
  const dir = gitTarget(await temp("assetgrove-doctor-profile-"));
  git(dir, ["lfs", "install", "--local"]);
  const profile = join(dir, "..", `doctor-934-${process.pid}.json`);
  await writeFile(profile, JSON.stringify(syntheticProfile()));
  const r = await cli(["doctor", "--profile", profile, "--target", dir, "--offline", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const doc = JSON.parse(r.stdout);
  assert.deepEqual([doc.findings, doc.errors], [[], []]);
  assertShape(doc.prerequisites);
});

test("a provider's key variable is checked for presence and its value never shown", async () => {
  const keyEnv = "ASSETGROVE_TEST_DOCTOR_KEY";
  writeSettings({
    providers: {
      scripted: { limit: { ...SCRIPTED_LIMIT } },
      hosted: { adapter: "openai", keyEnv, limit: { kind: "prepaid", usd: 5 } },
    },
  });
  const dir = bareGitTarget(await temp("assetgrove-doctor-key-"));
  const args = ["doctor", "--target", dir, "--offline", "--json"];
  const unset = JSON.parse((await cli(args, { env: { ...process.env, [keyEnv]: "" } })).stdout);
  const missing = byId(unset.prerequisites, "provider-key:hosted")!;
  assert.deepEqual([missing.status, missing.blocks], ["missing", "provider:hosted"]);
  assert.equal(byId(unset.prerequisites, "provider-key:scripted"), undefined);
  assert.deepEqual(
    unset.later.filter((l: { id: string }) => l.id !== "git-lfs-hooks"),
    [{ id: "provider-key:hosted", blocks: "provider:hosted", fix: missing.fix }],
  );
  const secret = "sk-synthetic-doctor-value-934";
  const r = await cli(args, { env: { ...process.env, [keyEnv]: secret } });
  assert.equal(byId(JSON.parse(r.stdout).prerequisites, "provider-key:hosted")!.status, "ok");
  assert.ok(!r.stdout.includes(secret) && !r.stderr.includes(secret));
  const seen = JSON.parse(r.stdout);
  assert.deepEqual(seen.keys, [
    {
      provider: "hosted",
      adapter: "openai",
      declared: true,
      keyEnv,
      keySeen: true,
      keyAttached: false,
      signUpUrl: null,
      keyUrl: "https://platform.openai.com/api-keys",
      fix: null,
    },
  ]);
  assert.equal(seen.server.from, "cli");
});

test("a pack that cannot run here is unsupported naming the platform; an absent one is missing", async () => {
  const unsupported = "assetgrove-fixture-elsewhere";
  const dir = await packProject(
    unsupported,
    `export default function () {
  const error = new Error("no build for this platform");
  error.code = "extension_unavailable";
  throw error;
}\n`,
  );
  const settings = {
    extensions: [unsupported, "assetgrove-fixture-absent"],
    path: settingsPath,
    providers: {},
  };
  await assert.rejects(
    loadExtensions(settings, dir, () => {}),
    { code: "extension_unavailable" },
  );
  const registry = await loadExtensions(settings, dir, () => {}, { tolerant: true });
  const list = await checkPrerequisites({ targetDir: dir, settings, extensions: registry });
  assertShape(list);
  const pack = byId(list, `pack:${unsupported}`)!;
  assert.deepEqual([pack.status, pack.blocks], ["unsupported", `pack:${unsupported}`]);
  assert.ok(pack.detail.includes(platformName()), pack.detail);
  assert.equal(byId(list, "pack:assetgrove-fixture-absent")!.status, "missing");
});

test("a pack that loads but says it cannot run here is unsupported naming the platform", async () => {
  const source = await readFile(join(fixture, "index.js"), "utf8");
  const entry = source.replace(
    'name: "fixture",',
    `name: "fixture",\n    unsupported: "no build for ${platformName()}",`,
  );
  assert.notEqual(entry, source);
  const name = "assetgrove-fixture-loads-elsewhere";
  const dir = await packProject(name, entry);
  const settings = { extensions: [name], path: settingsPath, providers: {} };
  const registry = await loadExtensions(settings, dir, () => {}, { tolerant: true });
  const list = await checkPrerequisites({
    targetDir: dir,
    settings,
    extensions: registry,
    offline: true,
  });
  assertShape(list);
  const pack = byId(list, `pack:${name}`)!;
  assert.deepEqual([pack.status, pack.blocks], ["unsupported", `pack:${name}`]);
  assert.ok(pack.detail.includes(platformName()), pack.detail);
});

test("each origin a loaded pack downloads from is asked once; one that does not answer is missing", async () => {
  const server = createServer((_req, res) => res.writeHead(200).end());
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const up = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const down = "http://127.0.0.1:9";
  const source = await readFile(join(fixture, "index.js"), "utf8");
  const entry = source.replace(
    'name: "fixture",',
    `name: "fixture",\n    downloadOrigins: [${JSON.stringify(up)}, ${JSON.stringify(down)}],`,
  );
  assert.notEqual(entry, source);
  const name = "assetgrove-fixture-downloads";
  const dir = await packProject(name, entry);
  const settings = { extensions: [name], path: settingsPath, providers: {} };
  const registry = await loadExtensions(settings, dir, () => {}, { tolerant: true });
  try {
    const list = await checkPrerequisites({ targetDir: dir, settings, extensions: registry });
    assertShape(list);
    const host = (o: string) => byId(list, `host:${new URL(o).host}`)!;
    assert.deepEqual([host(up).status, host(up).blocks], ["ok", `pack:${name}`]);
    assert.equal(host(down).status, "missing");
    const offline = await checkPrerequisites({
      targetDir: dir,
      settings,
      extensions: registry,
      offline: true,
    });
    assert.equal(offline.filter((p) => p.id.startsWith("host:")).length, 0);
  } finally {
    server.close();
  }
});

test("the MCP doctor tool runs without a profile and returns the CLI's prerequisites", async () => {
  const dir = bareGitTarget(await temp("assetgrove-doctor-mcp-"));
  const client = new Client({ name: "assetgrove-doctor-test", version: "0.0.0" });
  await connectMcp(client);
  try {
    const result = await client.callTool({
      name: "doctor",
      arguments: { target: dir, offline: true },
    });
    const doc = result.structuredContent as {
      exitCode: number;
      prerequisites: Prerequisite[];
      ready: unknown;
    };
    const cliRun = await cli(["doctor", "--target", dir, "--offline", "--json"]);
    assert.equal(doc.exitCode, cliRun.code);
    const viaCli = JSON.parse(cliRun.stdout);
    assert.deepEqual(doc.prerequisites, viaCli.prerequisites);
    assert.deepEqual(doc.ready, viaCli.ready);
  } finally {
    await client.close();
  }
});

test("doctor reports the running process: server fields, and a key the server does not see", async () => {
  const keyEnv = "ASSETGROVE_TEST_DOCTOR_SERVER_KEY";
  writeSettings({
    providers: {
      scripted: { limit: { ...SCRIPTED_LIMIT } },
      hosted: { adapter: "openai", keyEnv, limit: { kind: "prepaid", usd: 5 } },
    },
  });
  const dir = bareGitTarget(await temp("assetgrove-doctor-server-"));
  const version = JSON.parse(
    await readFile(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"),
  ).version;
  const client = new Client({ name: "assetgrove-doctor-test", version: "0.0.0" });
  await connectMcp(client, { env: { ...process.env, [keyEnv]: "" } });
  try {
    const call = async () =>
      (await client.callTool({ name: "doctor", arguments: { target: dir, offline: true } }))
        .structuredContent as {
        server: { from: string; startedAt: string; version: string };
        harness: { id: string; source: string };
        keys: Array<{ provider: string; keyEnv: string; keySeen: boolean; fix: string | null }>;
      };
    const doc = await call();
    assert.equal(doc.server.from, "server");
    assert.deepEqual(doc.harness, { id: "other", source: "default" });
    assert.ok(!Number.isNaN(Date.parse(doc.server.startedAt)));
    assert.equal(doc.server.version, version);
    assert.equal(doc.keys.length, 1);
    assert.deepEqual(
      [doc.keys[0]!.provider, doc.keys[0]!.keyEnv, doc.keys[0]!.keySeen],
      ["hosted", keyEnv, false],
    );
    const reconnect = keyRecipe("other").steps.find((s) => s.id === "other.plugin-registered")!
      .reconnect!;
    for (const part of ["key:other.plugin-registered", reconnect])
      assert.ok(doc.keys[0]!.fix?.includes(part), part);
  } finally {
    await client.close();
  }
  const viaCli = JSON.parse(
    (
      await cli(["doctor", "--target", dir, "--offline", "--json"], {
        env: { ...process.env, [keyEnv]: "" },
      })
    ).stdout,
  );
  assert.equal(viaCli.server.from, "cli");
  assert.equal(viaCli.keys[0].keySeen, false);
  assert.ok(viaCli.keys[0].fix.includes("key:other.plugin-registered"));
});

test("every harness's key fix names only steps its recipe has, the network secret first where there is one, else the plugin-registered one", () => {
  for (const id of HARNESSES) {
    const fix = keyFix({ id, source: "argument" }, "SOME_KEY", "server");
    const named = [...fix.matchAll(/key:(\S+)/g)].map((m) => m[1]!);
    const steps = keyRecipe(id).steps.map((s) => s.id);
    const secret = `${id}.network-secret`;
    assert.equal(named[0], steps.includes(secret) ? secret : `${id}.plugin-registered`);
    for (const step of named) assert.ok(steps.includes(step), `${id}: ${step}`);
  }
});

test("a provider whose adapter a left-out pack supplies does not stop doctor from listing the pack", async () => {
  writeSettings({
    extensions: ["assetgrove-fixture-absent"],
    providers: {
      scripted: { limit: { ...SCRIPTED_LIMIT } },
      x: { adapter: "absent-adapter", limit: { kind: "prepaid", usd: 5 } },
    },
  });
  const dir = bareGitTarget(await temp("assetgrove-doctor-absent-adapter-"));
  const r = await cli(["doctor", "--target", dir, "--offline", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const list = JSON.parse(r.stdout).prerequisites as Prerequisite[];
  assertShape(list);
  assert.equal(byId(list, "pack:assetgrove-fixture-absent")!.status, "missing");
});

test("Git LFS installed does not depend on the target directory existing", async () => {
  const present = await checkPrerequisites({
    targetDir: await temp("assetgrove-doctor-lfs-"),
    settings: {},
  });
  const absent = await checkPrerequisites({
    targetDir: join(await temp("assetgrove-doctor-gone-"), "absent"),
    settings: {},
  });
  assert.deepEqual(byId(absent, "git-lfs"), byId(present, "git-lfs"));
});

test("doctor checks the Git version for the git store and refuses store folders that share or nest", async () => {
  const S = await temp("assetgrove-doctor-roots-");
  const auth = { kind: "local" as const };
  const storage = (folder: string) => ({
    repositories: {},
    fetch: "explicit" as const,
    cache: {},
    stores: { m: { uri: pathToFileURL(folder).href, access: "read-write" as const, auth } },
    store: { use: "m" },
  });
  const check = (folder: string) =>
    checkPrerequisites({
      targetDir: S,
      settings: { stateDir: S, storage: storage(folder) },
      offline: true,
    });
  const list = await check(join(S, "m"));
  const gitCheck = byId(list, "git")!;
  assert.deepEqual([gitCheck.status, gitCheck.blocks], ["ok", "storage:git"]);
  const nested = byId(list, "storage-roots")!;
  assert.deepEqual([nested.status, nested.blocks], ["unsupported", "storage"]);
  assert.ok(nested.detail.includes("stores.m"), nested.detail);
  assert.equal(
    byId(await check(await temp("assetgrove-doctor-store-")), "storage-roots")!.status,
    "ok",
  );
  assert.equal(
    byId(await checkPrerequisites({ targetDir: S, settings: {} }), "storage-roots"),
    undefined,
  );
});

test("init's LFS hook install leaves a core.hooksPath outside the repository alone, failing hooks-path-shared", () => {
  const root = mkdtempSync(join(tmpdir(), "lfs-hooks-"));
  const shared = join(root, "shared-hooks");
  mkdirSync(shared);
  const repo = bareGitTarget(join(root, "repo"));
  git(repo, ["config", "--local", "core.hooksPath", shared]);
  const failure = installLfsHooks(repo);
  assert.equal(failure?.code, "hooks-path-shared");
  assert.equal(
    failure.code === "hooks-path-shared" && realpathSync(failure.hooksDir),
    realpathSync(shared),
  );
  assert.deepEqual(readdirSync(shared), []);
});
