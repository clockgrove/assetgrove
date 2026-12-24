/**
 * settings change --extension: a person's confirmation adds an extension package to
 * the developer settings' extensions list. The package is checked from the project before anything
 * is asked, the confirmation names it with its version, an already-listed package is unchanged, and
 * the pack then loads and its setup runs.
 */
import "../fixtures/env.ts";
import { settingsPath, useAttended, useHeadless, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createRunContext } from "../../src/commands/context.ts";
import { redact } from "../../src/redact.ts";
import { commands } from "../../src/commands/registry.ts";
import {
  flagProperties,
  parseCommandLine,
  runCommand,
  toolInputSchema,
} from "../../src/commands/runner.ts";
import type { ConfirmPort } from "../../src/confirm/prompt.ts";
import { loadSettings } from "../../src/settings.ts";
import { cli } from "../../src/testing/cli.ts";

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;

const PACK = "assetgrove-switch-pack";
const OTHER = "assetgrove-other-pack";
const OLD = "assetgrove-old-pack";
const BROKEN = "assetgrove-broken-pack";
const home = process.cwd();
let project = "";

/** A pack in the project's node_modules declaring `api`, whose extension has a setup. */
async function pack(name: string, version: string, api: number): Promise<void> {
  const dir = join(project, "node_modules", name);
  await mkdir(dir, { recursive: true });
  const manifest = {
    name,
    version,
    type: "module",
    peerDependencies: { "@clockgrove/assetgrove": ">=0.2.0" },
    assetgrove: { api, entry: "./index.js" },
  };
  await writeFile(join(dir, "package.json"), JSON.stringify(manifest));
  const ext = name.replace(/^assetgrove-|-pack$/g, "");
  await writeFile(
    join(dir, "index.js"),
    `export default { api: 3, name: ${JSON.stringify(ext)}, async setup() { return { ready: true }; } };\n`,
  );
}

before(async () => {
  project = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-settings-ext-")));
  await writeFile(join(project, "package.json"), JSON.stringify({ name: "a-game", private: true }));
  await pack(PACK, "1.2.3", 3);
  await pack(OTHER, "0.4.0", 3);
  await pack(OLD, "0.1.0", 1);
  await pack(BROKEN, "0.2.0", 3);
  await writeFile(
    join(project, "node_modules", BROKEN, "index.js"),
    "throw new Error('broken');\n",
  );
  // Packages resolve from the current project, as a CLI run in it resolves them.
  process.chdir(project);
});
after(async () => {
  process.chdir(home);
  await rm(project, { recursive: true, force: true });
});

const read = (): string => readFileSync(settingsPath, "utf8");
const readDoc = (): Doc => JSON.parse(read()) as Doc;

async function run(argv: string[], prompt?: ConfirmPort) {
  const names = commands.map((c) => c.name).sort((a, b) => b.length - a.length);
  const name = names.find((n) => argv.join(" ").startsWith(n))!;
  const command = commands.find((c) => c.name === name)!;
  const { args } = parseCommandLine(command, argv.slice(name.split(" ").length));
  return runCommand(command, args, {
    settings: loadSettings(),
    log: () => {},
    ...(prompt && { prompt }),
  });
}

const tty: ConfirmPort = { method: "tty", confirm: async () => true };

test("a package that does not resolve, or whose api core does not load, exits 2 naming it before anything is asked", async () => {
  for (const mode of [useHeadless, useAttended]) {
    mode();
    const bytes = read();
    for (const name of ["assetgrove-missing-pack", OLD]) {
      const r = await run(["settings", "change", "--extension", PACK, "--extension", name]);
      assert.equal(r.exitCode, 2, JSON.stringify(r.error));
      assert.match(r.error!.message, new RegExp(name));
    }
    assert.equal(read(), bytes);
  }
});

test("headless settings exit 8 and write nothing; confirm at the terminal adds the pack, which then loads and sets up", async () => {
  useHeadless();
  const bytes = read();
  const refused = await run(["settings", "change", "--extension", PACK]);
  assert.equal(refused.exitCode, 8);
  assert.equal(refused.error?.code, "confirmation_required");
  assert.equal(read(), bytes);

  useAttended();
  const asked = await run(["settings", "change", "--extension", PACK, "--run-usd", "5"]);
  assert.equal(asked.exitCode, 8);
  const id = asked.error!.confirmation!.id;
  const confirmed = await run(["confirm", id], tty);
  assert.equal(confirmed.exitCode, 0, JSON.stringify(confirmed.error));
  assert.equal((confirmed.fields!["request"] as Doc)["extensions"], `${PACK}@1.2.3`);
  assert.deepEqual(confirmed.fields!["written"], ["caps.runUsd", `extensions.${PACK}`]);
  const doc = readDoc();
  assert.deepEqual(doc["extensions"], [PACK]);
  assert.equal(doc["confirmedBy"][`extensions.${PACK}`].method, "terminal");

  const listed = await cli(["extensions", "--json"]);
  assert.equal(listed.code, 0, listed.stdout);
  const loaded = (JSON.parse(listed.stdout) as Doc)["extensions"] as Doc[];
  assert.deepEqual(
    loaded.map((e) => [e["package"], e["version"]]),
    [
      ["@clockgrove/assetgrove", loaded[0]!["version"]],
      [PACK, "1.2.3"],
    ],
  );
  const setup = await cli(["extensions", "setup", "switch", "--json"]);
  assert.equal(setup.code, 0, setup.stdout);
  assert.equal((JSON.parse(setup.stdout) as Doc)["ready"], true);
});

test("an already-listed package is unchanged; an accepted form adds another and keeps the first", async () => {
  useAttended();
  const base = readDoc();
  await writeFile(settingsPath, `${JSON.stringify({ ...base, extensions: [PACK] }, null, 2)}\n`);
  const bytes = read();
  const again = await run(["settings", "change", "--extension", PACK]);
  assert.equal(again.exitCode, 0, JSON.stringify(again.error));
  assert.deepEqual(again.fields!["unchanged"], [PACK]);
  assert.deepEqual(again.fields!["written"], []);
  assert.equal(read(), bytes);

  let shown: Doc = {};
  const form: ConfirmPort = {
    method: "elicitation",
    confirm: async () => true,
    edit: async (request) => {
      shown = request.details;
      return {};
    },
  };
  const tool = commands.find((c) => c.name === "settings change")!;
  const added = await runCommand(
    tool,
    { extensions: [PACK, OTHER] },
    { settings: loadSettings(), log: () => {}, prompt: form },
  );
  assert.equal(added.exitCode, 0, JSON.stringify(added.error));
  assert.equal(shown["extensions"], `${OTHER}@0.4.0`);
  assert.deepEqual(added.fields!["unchanged"], [PACK]);
  assert.deepEqual(added.fields!["written"], [`extensions.${OTHER}`]);
  const doc = readDoc();
  assert.deepEqual(doc["extensions"], [PACK, OTHER]);
  assert.deepEqual(Object.keys(doc["confirmedBy"]), [`extensions.${OTHER}`]);
  // The tool takes the list as extensions; the command line repeats --extension.
  assert.ok(Object.hasOwn(toolInputSchema(tool).properties, "extensions"));
  assert.ok(!Object.hasOwn(toolInputSchema(tool).properties, "extension"));
  assert.deepEqual(
    flagProperties(tool)
      .map(([name]) => name)
      .filter((n) => n.startsWith("extension")),
    ["extension"],
  );
});

test("a confirmed pack whose entry cannot load is not written", async () => {
  useAttended();
  const bytes = read();
  const form: ConfirmPort = {
    method: "elicitation",
    confirm: async () => true,
    edit: async () => ({}),
  };
  const r = await run(["settings", "change", "--extension", BROKEN], form);
  assert.equal(r.exitCode, 2);
  assert.equal(r.error?.code, "extension_refused");
  assert.equal(read(), bytes);
});

test("with no settings file, a confirmed change creates it with the format line and reports its path", async () => {
  const homes = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-settings-home-")));
  const env = {
    HOME: homes,
    XDG_CONFIG_HOME: join(homes, "config"),
    XDG_STATE_HOME: join(homes, "state"),
  };
  const created = join(homes, "config", "assetgrove", "settings.json");
  const settings = loadSettings({ env, platform: "linux" });
  assert.equal(settings.exists, false);
  const form: ConfirmPort = {
    method: "elicitation",
    confirm: async () => true,
    edit: async () => ({}),
  };
  const tool = commands.find((c) => c.name === "settings change")!;
  const r = await runCommand(
    tool,
    { extensions: [PACK] },
    { settings, env, log: () => {}, prompt: form },
  );
  assert.equal(r.exitCode, 0, JSON.stringify(r.error));
  assert.equal(r.fields!["path"], created);
  const doc = JSON.parse(readFileSync(created, "utf8")) as Doc;
  assert.equal(doc["format"], "assetgrove-settings/2");
  assert.deepEqual(doc["extensions"], [PACK]);
  await rm(homes, { recursive: true, force: true });
});

test("a confirmed addition keeps an unrelated absent package listed", async () => {
  writeSettings({ extensions: ["absent-pack"] });
  useAttended();
  const asked = await run(["settings", "change", "--extension", PACK]);
  assert.equal(asked.exitCode, 8);
  const result = await run(["confirm", asked.error!.confirmation!.id], tty);
  assert.equal(result.exitCode, 0, JSON.stringify(result.error));
  assert.deepEqual(readDoc()["extensions"], ["absent-pack", PACK]);
});

test("a missing pack keeps its configured provider key redacted", async () => {
  const keyEnv = "TEST_ABSENT_PACK_TOKEN";
  const value = "synthetic-absent-pack-value";
  const env = { ...process.env, [keyEnv]: value };
  writeSettings({
    extensions: ["assetgrove-absent-pack"],
    providers: { paint: { adapter: "absent:paint", keyEnv } },
  });
  await createRunContext({ cwd: project, env, log: () => {}, allowMissingPacks: true });
  assert.equal(redact(value, env), `[redacted:${keyEnv}]`);
});
