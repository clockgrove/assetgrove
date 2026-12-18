import { resetSettings, settingsPath, writeSettings } from "./fixtures/env.ts";
import { git } from "./fixtures/git.ts";
import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { after, test } from "node:test";
import { parseDocument } from "yaml";
import { commands } from "../src/commands/registry.ts";
import { parseCommandLine, runCommand } from "../src/commands/runner.ts";
import { providerFacts, suggestedRoutes } from "../src/dataflows.ts";
import { REFUSED_VARIABLES, replaceEnv } from "../src/env.ts";
import { HARNESSES, keyRecipe } from "../src/keys.ts";
import { promptPolicyCut } from "../src/policy/cuts.ts";
import { CORE_ADAPTERS } from "../src/providers/adapter.ts";
import { ProviderSet } from "../src/providers/index.ts";
import { cli as runCli } from "../src/testing/cli.ts";
import { searchSteps } from "../src/init.ts";
import { OPERATION_ROLES, OPERATION_SENDS } from "../src/routes.ts";
import { LIMIT_KINDS, loadSettings } from "../src/settings.ts";
import { connectMcp } from "../src/testing/mcp.ts";
import { Client } from "@modelcontextprotocol/client";
import { FRONT_MATTER } from "./fixtures/front-matter.ts";

const temporary: string[] = [];
after(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

// Built at run time, so this tracked file never holds an assignment.
const OPENAI = ["OPENAI", "API", "KEY"].join("_");
const GATEWAY = ["VERCEL", "AI", "GATEWAY", "API", "KEY"].join("_");
const TRIPO = ["TRIPO", "API", "KEY"].join("_");
const KEY_VALUE = `agk-test-${"fedcba9876543210"}-synthetic-init`;

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-init-")));
  temporary.push(dir);
  git(dir, ["init", "-q"]);
  return dir;
}

interface Result {
  code: number;
  stdout: string;
  stderr: string;
  json: InitJson;
}

/** The parsed --json output. */
interface InitJson {
  defaults: Record<string, string>;
  files: Array<{ path: string; role: string; status: string; adds?: string[] }>;
  preview?: boolean;
  apply: { command: string; mcp: { tool: string; arguments: Record<string, unknown> } };
  sentKinds: Record<string, string>;
  steps: Array<{
    id: string;
    status: string;
    tool?: string;
    detail: string;
    providerIds?: string[];
    suggestedRoles?: Record<string, { provider: string; model: string }>;
    suggestedRoutes?: Record<string, { provider: string; model: string }>;
  }>;
  providers: Array<{
    providerId: string;
    declared: boolean;
    host: string | null;
    upstreams: string[];
    keyEnv: string;
    keySeen: boolean;
    signUpUrl: string;
    keyUrl: string;
    limitKinds: string[];
    receives: Record<string, string[]>;
  }>;
  keys: Array<Record<string, unknown>>;
  audioQuestions: Array<{
    field: string;
    question: string;
    offered: Record<string, number>;
    source: string;
  }>;
  conflicts: string[];
  error: { code: string; providerIds?: string[] };
}

async function cli(args: string[], extra: Record<string, string> = {}): Promise<Result> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of [GATEWAY, OPENAI, ...REFUSED_VARIABLES]) delete env[name];
  const { code, stdout, stderr } = await runCli(args, { env: { ...env, ...extra } });
  let json: InitJson;
  try {
    json = JSON.parse(stdout) as InitJson;
  } catch {
    json = undefined as unknown as InitJson;
  }
  return { code, stdout, stderr, json };
}

function initArgs(dir: string, world = "Synthetic world", more: string[] = []): string[] {
  return [
    "init",
    "--directory",
    dir,
    "--profile-preset",
    "sprite-32",
    "--style-preset",
    "cozy-storybook",
    "--world",
    world,
    ...more,
    "--json",
  ];
}

/** Every file under `dir` (not `.git`) with its content and mtime. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(current: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else {
        const info = await stat(path);
        out[path] = `${info.mtimeMs}:${await readFile(path, "utf8")}`;
      }
    }
  }
  await walk(dir);
  return out;
}

async function repository(files: Record<string, string>): Promise<string> {
  const dir = tempDir();
  git(dir, ["init", "-q"]);
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), content);
  }
  git(dir, ["add", "-A"]);
  return dir;
}

async function checkSkill(path: string): Promise<void> {
  const text = await readFile(path, "utf8");
  const match = FRONT_MATTER.exec(text);
  assert.ok(match, `${path}: front matter`);
  const doc = parseDocument(match[1]!, { strict: true, uniqueKeys: true });
  assert.deepEqual(doc.errors, [], `${path}: strict YAML`);
  const data = doc.toJS() as { name?: unknown; description?: unknown };
  assert.equal(data.name, basename(dirname(path)), `${path}: name matches its folder`);
  assert.match(String(data.name), /^[a-z0-9-]{1,64}$/, `${path}: name characters`);
  assert.equal(typeof data.description, "string", `${path}: description`);
  assert.ok((data.description as string).length <= 1024, `${path}: description length`);
  assert.ok(text.split("\n").length < 500, `${path}: under 500 lines`);
}

test("a bible written from a preset alone matches the pinned file byte for byte", async () => {
  const dir = tempDir();
  const result = await cli(initArgs(dir));
  assert.equal(result.code, 0, result.stderr);
  const pinned = new URL("./fixtures/bible/cozy-storybook-init.txt", import.meta.url);
  assert.equal(
    await readFile(join(dir, ".assetgrove", "art-direction", "BIBLE.md"), "utf8"),
    await readFile(pinned, "utf8"),
  );
});

test("init asks for audio.loudness, offering the EBU R128 reference and writing nothing", async () => {
  const dir = tempDir();
  const result = await cli(initArgs(dir));
  assert.equal(result.code, 0, result.stderr);
  const [question, ...rest] = result.json.audioQuestions;
  assert.equal(rest.length, 0);
  assert.equal(question!.field, "audio.loudness");
  assert.deepEqual(question!.offered, { target: -23, truePeakCeiling: -1 });
  assert.match(question!.question, /no default/);
  assert.match(question!.question, /settings' audio\.loudness/);
  assert.match(question!.source, /EBU R 128/);
  const profile = JSON.parse(await readFile(join(dir, ".assetgrove", "profile.json"), "utf8"));
  assert.equal(profile.audio, undefined);
  const human = await cli(initArgs(tempDir()).filter((a) => a !== "--json"));
  assert.match(human.stdout, /Audio questions:\n- audio\.loudness: .*-23/);
});

test("a second run changes nothing and reports done", async () => {
  const dir = tempDir();
  const first = await cli(initArgs(dir));
  assert.equal(first.code, 0, first.stderr);
  assert.ok(first.json.files.every((f: { status: string }) => f.status !== "unchanged"));
  const before = await snapshot(dir);
  const second = await cli(initArgs(dir));
  assert.equal(second.code, 0, second.stderr);
  assert.ok(second.json.files.length > 0);
  assert.ok(second.json.files.every((f: { status: string }) => f.status === "unchanged"));
  assert.equal(second.json.steps.find((s) => s.id === "files")!.status, "done");
  assert.deepEqual(await snapshot(dir), before);
});

test("init with only --directory fills and lists its defaults, and naming them writes the same files", async () => {
  const dir = tempDir();
  const first = await cli(["init", "--directory", dir, "--json"]);
  assert.equal(first.code, 0, first.stderr);
  assert.deepEqual(first.json.defaults, {
    profilePreset: "sprite-32",
    stylePreset: "cozy-storybook",
    world: basename(dir),
  });
  const before = await snapshot(dir);
  const second = await cli(initArgs(dir, basename(dir)));
  assert.equal(second.code, 0, second.stderr);
  assert.deepEqual(second.json.defaults, {});
  assert.ok(second.json.files.every((f) => f.status === "unchanged"));
  assert.deepEqual(await snapshot(dir), before);
});

test("a differing file is refused without --overwrite and replaced with it", async () => {
  const dir = tempDir();
  assert.equal((await cli(initArgs(dir))).code, 0);
  const bible = join(dir, ".assetgrove", "art-direction", "BIBLE.md");
  await writeFile(bible, `${await readFile(bible, "utf8")}\nedited\n`);
  const edited = await snapshot(dir);
  const refused = await cli(initArgs(dir));
  assert.equal(refused.code, 2);
  assert.equal(refused.json.error.code, "invalid_input");
  assert.ok(refused.json.conflicts.includes(bible));
  assert.deepEqual(await snapshot(dir), edited);

  const another = await cli(initArgs(dir, "Another world"));
  assert.equal(another.code, 2);
  assert.ok(another.json.conflicts.includes(bible));
  assert.deepEqual(await snapshot(dir), edited);

  const replaced = await cli(initArgs(dir, "Another world", ["--overwrite"]));
  assert.equal(replaced.code, 0, replaced.stderr);
  const status = (role: string) => replaced.json.files.find((f) => f.role === role)!.status;
  assert.equal(status("bible"), "overwritten");
  assert.match(await readFile(bible, "utf8"), /Another world/);
});

test("a tracked key value refuses init with the guard step and writes nothing", async () => {
  const dir = await repository({ "notes.txt": `the key is ${KEY_VALUE}\n` });
  const before = await snapshot(dir);
  const result = await cli(initArgs(dir), { [OPENAI]: KEY_VALUE });
  assert.equal(result.code, 2);
  assert.equal(result.json.error.code, "key_tracked");
  assert.ok(
    result.json.steps.some(
      (s: { id: string; status: string }) => s.id === "guard" && s.status === "refused",
    ),
  );
  assert.ok(!result.stdout.includes(KEY_VALUE) && !result.stderr.includes(KEY_VALUE));
  assert.deepEqual(await snapshot(dir), before);
  assert.deepEqual(
    (await readdir(dir)).sort(),
    [".git", "notes.txt"].sort(),
    "no .assetgrove, no .gitignore",
  );
});

test("a tracked key-name assignment refuses init with an empty environment", async () => {
  const dir = await repository({ ".env": `${OPENAI}=sk-proj-Q7mZ2xL9vB4nK8wR1tY6\n` });
  const before = await snapshot(dir);
  const result = await cli(initArgs(dir));
  assert.equal(result.code, 2);
  assert.equal(result.json.error.code, "key_tracked");
  assert.ok(
    result.json.steps.some(
      (s: { id: string; status: string }) => s.id === "guard" && s.status === "refused",
    ),
  );
  assert.ok(!result.stdout.includes("sk-proj-Q7mZ2xL9vB4nK8wR1tY6"));
  assert.deepEqual(await snapshot(dir), before);
  assert.equal((await readdir(dir)).includes(".assetgrove"), false);
});

test("init writes no settings file, key or harness config", async () => {
  const dir = tempDir();
  const settingsBefore = await readFile(settingsPath, "utf8");
  const result = await cli(initArgs(dir), { [OPENAI]: KEY_VALUE });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(!result.stdout.includes(KEY_VALUE));
  const forbidden = [
    "settings.json",
    "settings.local.json",
    ".mcp.json",
    "config.toml",
    "mcp-config.json",
    ".claude.json",
    ".env",
  ];
  for (const file of result.json.files as Array<{ path: string }>) {
    assert.notEqual(file.path, settingsPath);
    for (const name of forbidden) assert.ok(!file.path.endsWith(name), `${file.path} ends ${name}`);
    assert.ok(!(await readFile(file.path, "utf8")).includes(KEY_VALUE), file.path);
  }
  for (const path of Object.keys(await snapshot(dir)))
    for (const name of forbidden) assert.ok(!path.endsWith(name), path);
  assert.equal(await readFile(settingsPath, "utf8"), settingsBefore);
});

test("the settings step needs a person and the key recipe steps follow per harness", async () => {
  const settings = loadSettings();
  for (const harness of ["claude-code", "codex"] as const) {
    assert.ok((HARNESSES as readonly string[]).includes(harness));
    const dir = tempDir();
    const result = await cli(initArgs(dir, "Synthetic world", ["--harness", harness]));
    assert.equal(result.code, 0, result.stderr);
    const steps = result.json.steps as Array<{
      id: string;
      status: string;
      tool?: string;
      detail: string;
    }>;
    const settingsStep = steps.find((s) => s.id === "settings")!;
    assert.equal(settingsStep.status, "needs-person");
    assert.equal(settingsStep.tool, "settings_change");
    assert.match(settingsStep.detail, /settings_change/);
    const recipe = keyRecipe(harness, {
      configDir: settings.configDir,
      stateDir: settings.stateDir,
    });
    assert.ok(recipe.steps.length > 0);
    const ids = steps.map((s) => s.id);
    const keySteps = steps.slice(ids.indexOf("accounts") + 1, ids.indexOf("settings"));
    assert.deepEqual(
      keySteps.map((s) => s.id),
      recipe.steps.map((s) => s.id),
    );
    for (const step of keySteps) assert.equal(step.status, "needs-person", step.id);
    assert.deepEqual(result.json.providers, JSON.parse(JSON.stringify(providerFacts(settings))));
    // The data-flow notice says how a reference image leaves (#1088).
    const retention = result.json.steps.find((s) => s.id === "notice.retention");
    assert.deepEqual((retention as { referenceImages?: unknown }).referenceImages, {
      orientation: "applied",
      metadata: "removed",
    });
  }
});

/** A machine with no settings file: the default locations, under a new folder outside any project. */
function freshMachine(): Record<string, string> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-init-machine-")));
  temporary.push(home);
  const [config, state] = [join(home, "config"), join(home, "state")];
  return {
    ASSETGROVE_CONFIG: "",
    ...{ XDG_CONFIG_HOME: config, APPDATA: config },
    ...{ XDG_STATE_HOME: state, LOCALAPPDATA: state },
  };
}

/** Every file under `dir` and the machine's folders, `.git` included, with its content and mtime. */
async function everything(dir: string, machine: Record<string, string>) {
  const out: Record<string, string> = {};
  const roots = [dir, dirname(machine["XDG_CONFIG_HOME"]!)];
  for (const root of roots)
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      out[path] = `${(await stat(path)).mtimeMs}:${await readFile(path, "base64")}`;
    }
  return out;
}

const APPLIED: Record<string, string> = {
  "would-write": "written",
  "would-change": "changed",
  "would-overwrite": "overwritten",
  unchanged: "unchanged",
};

test("init --preview writes nothing, and the same call without it changes exactly the files it listed (#1073)", async () => {
  const machine = freshMachine();
  const dir = tempDir();
  await writeFile(join(dir, ".gitignore"), "node_modules/\n");
  const args = (...more: string[]) => initArgs(dir, "Synthetic world", more);
  const before = await everything(dir, machine);

  const preview = await cli(args("--preview"), machine);
  assert.equal(preview.code, 0, preview.stderr);
  assert.deepEqual(await everything(dir, machine), before);
  assert.deepEqual([preview.json.preview, preview.json.conflicts], [true, []]);
  assert.deepEqual(preview.json.apply.mcp.arguments, {
    directory: dir,
    profilePreset: "sprite-32",
    stylePreset: "cozy-storybook",
    world: "Synthetic world",
  });

  // The same call for real reports each file as the preview said it would, and the tree, the
  // settings and state folders and .git differ in those paths alone.
  const real = await cli(args(), machine);
  assert.equal(real.code, 0, real.stderr);
  assert.deepEqual(
    real.json.files,
    preview.json.files.map((f) => ({ ...f, status: APPLIED[f.status] })),
  );
  const after = await everything(dir, machine);
  assert.deepEqual(
    Object.keys({ ...before, ...after })
      .filter((path) => after[path] !== before[path])
      .sort(),
    real.json.files
      .filter((f) => f.status !== "unchanged")
      .map((f) => f.path)
      .sort(),
  );
  const ignore = preview.json.files.find((f) => f.role === "gitignore")!;
  assert.equal(ignore.status, "would-change");
  assert.deepEqual((await readFile(ignore.path, "utf8")).split("\n").filter(Boolean), [
    "node_modules/",
    ...ignore.adds!,
  ]);
  const lfs = preview.json.files.find((f) => f.role === "gitattributes")!;
  assert.ok(lfs.adds!.some((line) => line.includes("filter=lfs")));
  assert.ok(lfs.adds!.every((line) => readFileSync(lfs.path, "utf8").split("\n").includes(line)));

  // A differing file: the preview says the call would refuse, and it does; with --overwrite the
  // preview says it would be replaced, and still writes nothing.
  const bible = real.json.files.find((f) => f.role === "bible")!.path;
  await writeFile(bible, "edited\n");
  const edited = await everything(dir, machine);
  const conflict = await cli(args("--preview"), machine);
  assert.equal(conflict.code, 0, conflict.stderr);
  assert.deepEqual(conflict.json.conflicts, [bible]);
  assert.equal(conflict.json.files.find((f) => f.path === bible)!.status, "conflict");
  assert.equal(conflict.json.steps.find((s) => s.id === "files")!.status, "refused");
  const refused = await cli(args(), machine);
  assert.deepEqual([refused.code, refused.json.conflicts], [2, [bible]]);
  const replace = await cli(args("--overwrite", "--preview"), machine);
  assert.equal(replace.json.files.find((f) => f.path === bible)!.status, "would-overwrite");
  assert.deepEqual(await everything(dir, machine), edited);
});

test("over MCP with no settings file, init previews and its apply arguments write what it listed, and doctor says whether the server sees a listed provider's key", async () => {
  const dir = tempDir();
  const client = new Client({ name: "assetgrove-init-test", version: "0.0.0" });
  await connectMcp(client, { env: { ...process.env, ...freshMachine(), [TRIPO]: KEY_VALUE } });
  try {
    const call = async (name: string, args: Record<string, unknown>) =>
      (await client.callTool({ name, arguments: args })).structuredContent as InitJson;
    const preview = await call("init", { directory: dir, preview: true });
    assert.deepEqual(await snapshot(dir), {});
    assert.ok(preview.files.length > 0);
    assert.ok(preview.files.every((f) => f.status === "would-write"));
    assert.deepEqual(preview.apply.mcp, { tool: "init", arguments: { directory: dir } });
    const real = await call("init", preview.apply.mcp.arguments);
    assert.deepEqual(
      real.files,
      preview.files.map((f) => ({ ...f, status: "written" })),
    );
    assert.deepEqual(Object.keys(await snapshot(dir)).sort(), real.files.map((f) => f.path).sort());

    const doctor = await call("doctor", { target: dir, offline: true, providers: "tripo" });
    assert.deepEqual(
      doctor.keys.map((k) => [k["provider"], k["declared"], k["keyEnv"], k["keySeen"]]),
      [["tripo", false, TRIPO, true]],
    );
    assert.ok(!JSON.stringify(doctor).includes(KEY_VALUE));
  } finally {
    await client.close();
  }
});

test("with no settings file, init --providers lists each provider's account, key and what it receives, and doctor reports each key (#1074)", async () => {
  const machine = { ...freshMachine(), [TRIPO]: KEY_VALUE };
  const dir = tempDir();
  const asked = ["--providers", "vercel-ai-gateway,tripo"];
  const result = await cli(initArgs(dir, "Synthetic world", [...asked, "--preview"]), machine);
  assert.equal(result.code, 0, result.stderr);
  const [gateway, tripo] = result.json.providers as [
    InitJson["providers"][0],
    InitJson["providers"][0],
  ];
  assert.deepEqual(
    [gateway.providerId, gateway.declared, gateway.host, gateway.keyEnv, gateway.keySeen],
    ["vercel-ai-gateway", false, "ai-gateway.vercel.sh", GATEWAY, false],
  );
  assert.deepEqual(
    [tripo.providerId, tripo.declared, tripo.host, tripo.keyEnv, tripo.keySeen, tripo.upstreams],
    ["tripo", false, "api.tripo3d.ai", TRIPO, true, []],
  );
  assert.ok(gateway.upstreams.includes("google"));
  for (const provider of [gateway, tripo]) {
    assert.ok(URL.canParse(provider.signUpUrl) && URL.canParse(provider.keyUrl));
    assert.ok(provider.limitKinds.length > 0);
    for (const kind of provider.limitKinds)
      assert.ok((LIMIT_KINDS as readonly string[]).includes(kind), kind);
  }
  // A photo goes only to the providers of the routes that carry one; Tripo is sent the bible's
  // references and handles of its own models. Every core operation says what it carries.
  assert.deepEqual(gateway.receives["photos"], ["turnaround", "reference-view"]);
  assert.deepEqual(tripo.receives, {
    photos: [],
    references: ["model3d"],
    sources: [],
    library: [],
    generated: ["rig3d", "clips3d"],
  });
  assert.deepEqual(Object.keys(result.json.sentKinds), Object.keys(tripo.receives));
  assert.deepEqual(Object.keys(OPERATION_SENDS), Object.keys(OPERATION_ROLES));
  assert.equal(result.json.steps.find((s) => s.id === "accounts")!.status, "needs-person");

  const doctor = await cli(["doctor", "--target", dir, "--offline", ...asked, "--json"], machine);
  assert.deepEqual(
    doctor.json.keys.map((k) => [k["provider"], k["keyEnv"], k["keySeen"], k["keyUrl"]]),
    [gateway, tripo].map((p) => [p.providerId, p.keyEnv, p.keySeen, p.keyUrl]),
  );
  for (const output of [result, doctor])
    assert.ok(!output.stdout.includes(KEY_VALUE) && !output.stderr.includes(KEY_VALUE));
});

/** `confirm <id>` on that machine, as the person at its terminal who accepts. */
async function confirmOn(machine: Record<string, string>, id: string) {
  const restore = replaceEnv({ ...process.env, ...machine });
  try {
    const command = commands.find((c) => c.name === "confirm")!;
    return await runCommand(command, parseCommandLine(command, [id]).args, {
      settings: loadSettings(),
      log: () => {},
      prompt: { method: "tty", confirm: async () => true },
    });
  } finally {
    restore();
  }
}

test("with no settings file, the README's settings change and init's settings step name one provider id, and following them declares its limit with no refused call (#1076)", async () => {
  const machine = freshMachine();
  const settingsStep = async (more: string[] = []) => {
    const result = await cli(initArgs(tempDir(), "Synthetic world", more), machine);
    assert.equal(result.code, 0, result.stderr);
    return result.json.steps.find((s) => s.id === "settings")!;
  };
  // The quick start's own command line, as written.
  const readme = await readFile(join(import.meta.dirname, "..", "README.md"), "utf8");
  const line = [...readme.matchAll(/```sh\r?\n([\s\S]*?)```/g)]
    .flatMap((block) => block[1]!.split(/\r?\n/))
    .find((command) => command.startsWith("npx assetgrove settings change "));
  assert.ok(line, "the README's quick start declares the limit with settings change");
  const args = line.trim().split(/\s+/).slice(2);
  const provider = /(?:^|,)provider=([^,]+)/.exec(args[args.indexOf("--limit") + 1]!)![1]!;

  // Before any file exists, init names that same id: the one whose entry a confirmed limit creates.
  assert.deepEqual((await settingsStep()).providerIds, [provider]);

  // The command refuses nothing: it waits on the person (exit 8), and their confirm writes the limit.
  const asked = await cli([...args, "--json"], machine);
  assert.equal(asked.code, 8, asked.stdout);
  const { code, confirmation } = (
    asked.json as unknown as { error: { code: string; confirmation: { kind: string; id: string } } }
  ).error;
  assert.equal(code, "confirmation_required");
  assert.equal(confirmation.kind, "settings");
  const confirmed = await confirmOn(machine, confirmation.id);
  assert.equal(confirmed.exitCode, 0, JSON.stringify(confirmed.error));
  assert.deepEqual(confirmed.fields["written"], [`providers.${provider}.limit`]);

  const checked = (await cli(["settings", "check", "--json"], machine)).json as unknown as {
    providers: Array<{ provider: string; limit: { declared: boolean } }>;
  };
  assert.deepEqual(
    checked.providers.map((p) => [p.provider, p.limit.declared]),
    [[provider, true]],
  );
  // With the entry written init names it, then a core adapter --providers asks for that has none.
  assert.deepEqual((await settingsStep()).providerIds, [provider]);
  assert.deepEqual((await settingsStep(["--providers", "anthropic"])).providerIds, [
    provider,
    "anthropic",
  ]);
});

test("declaring exactly what init's settings step suggests leaves settings a paid command's dry run forecasts under", async () => {
  // Gateway beside Tripo share no operation; OpenAI ahead of the gateway shares most of them.
  for (const [asked, entries] of [
    ["vercel-ai-gateway,tripo", false],
    ["openai,vercel-ai-gateway", true],
  ] as const) {
    const machine = freshMachine();
    const dir = tempDir();
    const init = await cli(initArgs(dir, "Synthetic world", ["--providers", asked]), machine);
    assert.equal(init.code, 0, init.stderr);
    const step = init.json.steps.find((s) => s.id === "settings")!;
    const suggested = { roles: step.suggestedRoles!, routes: step.suggestedRoutes! };
    assert.equal(Object.keys({ ...suggested.roles, ...suggested.routes }).length > 0, entries);
    const limits = step.providerIds!.flatMap((id) => [
      "--limit",
      `provider=${id},kind=prepaid,usd=20`,
    ]);
    const change = await cli(["settings", "change", ...limits, "--json"], machine);
    const { confirmation } = (change.json as unknown as { error: { confirmation: { id: string } } })
      .error;
    assert.equal((await confirmOn(machine, confirmation.id)).exitCode, 0);

    // The person's hand edit: the suggested entries, exactly as init gave them.
    const path = join(machine["XDG_CONFIG_HOME"]!, "assetgrove", "settings.json");
    const settings = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    await writeFile(path, JSON.stringify({ ...settings, ...suggested }));

    const spec = join(dir, "fern.json");
    await writeFile(
      spec,
      JSON.stringify({ kind: "still", assetId: "fern", animationFamily: "idle" }),
    );
    const plan = await cli(
      [
        "plan",
        ...["--spec", spec, "--bible", join(dir, ".assetgrove", "art-direction", "BIBLE.md")],
        ...["--profile", join(dir, ".assetgrove", "profile.json"), "--out", join(dir, "plan.json")],
        ...["--dry-run", "--json"],
      ],
      machine,
    );
    assert.equal(plan.code, 0, `${asked}: ${plan.stdout}`);
    const forecast = plan.json as unknown as {
      forecastUsd: number;
      jobs: Array<{ provider: string }>;
    };
    assert.ok(forecast.forecastUsd > 0, asked);
    assert.ok(forecast.jobs.some((job) => job.provider === asked.split(",")[0]));
  }
});

test("for each core adapter alone and each ordered pair, the settings with init's suggestion load, and every operation is on the default route of the first that serves it", () => {
  const core = CORE_ADAPTERS.filter((adapter) => adapter.account !== undefined);
  const sets = [
    ...core.map((a) => [a]),
    ...core.flatMap((a) => core.filter((b) => b !== a).map((b) => [a, b])),
  ];
  for (const set of sets) {
    const asked = set.map((adapter) => adapter.id);
    const providers = Object.fromEntries(asked.map((id) => [id, {}]));
    const base = { providers: {}, roles: {}, routes: {}, path: settingsPath };
    const { promptPolicy, ...suggested } = suggestedRoutes(base, { asked });
    // Once each has its entry, the suggestion is still what the settings need.
    assert.deepEqual(suggestedRoutes({ ...base, providers }, { asked }).roles, suggested.roles);
    if (set.length === 1) assert.deepEqual(suggested, { roles: {}, routes: {} });

    // Loading refuses a role or route with no price (settings_invalid).
    const { routes } = ProviderSet.fromSettings({ ...base, providers, ...suggested }, { env: {} });
    for (const operation of Object.keys(OPERATION_ROLES)) {
      const serving = set.filter((adapter) => adapter.defaultRoutes?.[operation] !== undefined);
      if (serving.length === 0) continue;
      // The prompt-policy check runs only where a cut is measured: on the first measured one.
      const cut = (a: (typeof serving)[number]) =>
        promptPolicyCut(a.id, a.defaultRoutes![operation]!.model) !== undefined;
      const first = (operation === "prompt-policy" && serving.find(cut)) || serving[0]!;
      const route = routes[operation]!;
      assert.deepEqual(
        [route.provider, route.model],
        [first.id, first.defaultRoutes![operation]!.model],
        `${asked.join(",")}: ${operation}`,
      );
      if (operation === "prompt-policy")
        assert.equal(promptPolicy?.measured, cut(first), asked.join(","));
    }
  }
  // What docs/settings.md says the gateway beside Anthropic needs, and beside Tripo.
  const roles = (asked: string[]) =>
    Object.keys(
      suggestedRoutes({ providers: {}, roles: {}, routes: {}, path: settingsPath }, { asked })
        .roles,
    );
  assert.deepEqual(roles(["anthropic", "vercel-ai-gateway"]), ["vision", "decisions", "planning"]);
  assert.deepEqual(roles(["vercel-ai-gateway", "tripo"]), []);
});

test("with no provider in the settings a paid command's route_unavailable names the ids init's settings step names; with one, none", async () => {
  const machine = freshMachine();
  const dir = tempDir();
  const init = await cli(initArgs(dir), machine);
  assert.equal(init.code, 0, init.stderr);
  const spec = join(dir, "fern.json");
  await writeFile(
    spec,
    JSON.stringify({ kind: "still", assetId: "fern", animationFamily: "idle" }),
  );
  const plan = [
    "plan",
    ...["--spec", spec, "--bible", join(dir, ".assetgrove", "art-direction", "BIBLE.md")],
    ...["--profile", join(dir, ".assetgrove", "profile.json"), "--out", join(dir, "plan.json")],
    ...["--dry-run", "--json"],
  ];
  const unconfigured = await cli(plan, machine);
  assert.equal(unconfigured.code, 2, unconfigured.stdout);
  assert.equal(unconfigured.json.error.code, "route_unavailable");
  assert.deepEqual(
    unconfigured.json.error.providerIds,
    init.json.steps.find((s) => s.id === "settings")!.providerIds,
  );

  // A provider that serves no image route: the settings name the route, not a provider to declare.
  writeSettings({ providers: { anthropic: { limit: { kind: "prepaid", usd: 5 } } } });
  const unrouted = await cli(plan);
  assert.equal(unrouted.code, 2, unrouted.stdout);
  assert.equal(unrouted.json.error.code, "route_unavailable");
  assert.equal(unrouted.json.error.providerIds, undefined);
});

test("bible init is gone", async () => {
  const dir = tempDir();
  const result = await cli([
    "bible",
    "init",
    "--directory",
    dir,
    "--world",
    "W",
    "--preset",
    "cozy-storybook",
  ]);
  assert.equal(result.code, 2);
  assert.deepEqual(await readdir(dir), [".git"]);
});

test("the skills init writes meet the Agent Skills rules and are identical", async () => {
  const dir = tempDir();
  assert.equal((await cli(initArgs(dir))).code, 0);
  const paths = [".claude", ".agents"].map((root) =>
    join(dir, root, "skills", "art-direction", "SKILL.md"),
  );
  for (const path of paths) await checkSkill(path);
  const [claude, agents] = await Promise.all(paths.map((p) => readFile(p, "utf8")));
  assert.equal(claude, agents);
});

test("init reports a step when the search package is installed but not listed, and none once it is", async () => {
  const dir = tempDir();
  const pkg = join(dir, "node_modules", "@clockgrove", "assetgrove-search");
  await mkdir(pkg, { recursive: true });
  await writeFile(
    join(pkg, "package.json"),
    JSON.stringify({ name: "@clockgrove/assetgrove-search", version: "0.0.0" }),
  );
  try {
    writeSettings({});
    const unlisted = await cli(initArgs(dir));
    assert.equal(unlisted.code, 0, unlisted.stderr);
    const step = unlisted.json.steps.find((s) => s.id === "search");
    assert.equal(step?.status, "needs-person");
    assert.match(step!.detail, /@clockgrove\/assetgrove-search/);
    assert.ok(step!.detail.includes(settingsPath), step!.detail);

    // Listed, it loads (src/extensions/registry.ts) and init asks nothing more of the person.
    const listed = { ...loadSettings(), extensions: ["@clockgrove/assetgrove-search"] };
    assert.deepEqual(searchSteps(dir, listed), []);

    const bare = await cli(initArgs(tempDir()));
    assert.equal(
      bare.json.steps.find((s) => s.id === "search"),
      undefined,
    );
  } finally {
    resetSettings();
  }
});

test("with a remote store configured, init's output carries the shared-index notice", async () => {
  try {
    writeSettings({
      search: {
        store: {
          uri: "s3://team-bucket/assets",
          credentialsEnv: { accessKeyId: "AG_KEY_ID", secretAccessKey: "AG_SECRET" },
        },
      },
    });
    const result = await cli(initArgs(tempDir()));
    assert.equal(result.code, 0, result.stderr);
    const notice = result.json.steps.find((s) => s.id === "notice.shared-index");
    assert.equal(notice?.status, "notice");
    assert.match(
      notice!.detail,
      /a shared index exposes embeddings to whoever can read the bucket/i,
    );
    assert.match(notice!.detail, /s3:\/\/team-bucket\/assets/);

    writeSettings({});
    const none = await cli(initArgs(tempDir()));
    assert.equal(
      none.json.steps.find((s) => s.id === "notice.shared-index"),
      undefined,
    );
  } finally {
    resetSettings();
  }
});

const LIBRARY = "assets/source";
const gitOut = (dir: string, ...args: string[]) => git(dir, args);

test("init writes one marked block in the library root's .gitattributes and none at the repository root", async () => {
  const dir = tempDir();
  const first = await cli(initArgs(dir));
  assert.equal(first.code, 0, first.stderr);
  const path = join(dir, LIBRARY, ".gitattributes");
  const text = await readFile(path, "utf8");
  assert.equal(text.match(/# BEGIN assetgrove/g)?.length, 1);
  for (const ext of ["png", "jpg", "jpeg", "webp", "gif", "glb", "ktx2", "wav", "ogg"])
    assert.ok(text.includes(`*.${ext} filter=lfs diff=lfs merge=lfs -text\n`), ext);
  for (const rule of [
    "*.md text eol=lf",
    "*.review.json text eol=lf",
    "*.provenance.json text eol=lf",
    "index.md merge=union",
    "log.md merge=union",
    "*.review.json merge=union",
  ])
    assert.ok(text.includes(`${rule}\n`), rule);
  await assert.rejects(readFile(join(dir, ".gitattributes"), "utf8"), { code: "ENOENT" });
  assert.deepEqual(
    first.json.files.filter((f) => f.role === "gitattributes").map((f) => f.path),
    [path],
  );
  const before = await snapshot(dir);
  const second = await cli(initArgs(dir));
  assert.equal(second.code, 0, second.stderr);
  assert.ok(second.json.files.every((f) => f.status === "unchanged"));
  assert.deepEqual(await snapshot(dir), before);
  // Git itself maps a library PNG to lfs and one outside the library to nothing.
  assert.match(gitOut(dir, "check-attr", "filter", "--", `${LIBRARY}/a/b.png`), /filter: lfs/);
  assert.match(gitOut(dir, "check-attr", "filter", "--", "elsewhere/b.png"), /filter: unspecified/);
});

test("init keeps the lines around its block and replaces a stale block in place", async () => {
  const dir = tempDir();
  await mkdir(join(dir, LIBRARY), { recursive: true });
  const path = join(dir, LIBRARY, ".gitattributes");
  await writeFile(
    path,
    "*.psd filter=lfs diff=lfs merge=lfs -text\n# BEGIN assetgrove (old)\n*.png -text\n# END assetgrove\n*.bin binary\n",
  );
  assert.equal((await cli(initArgs(dir))).code, 0);
  const text = await readFile(path, "utf8");
  assert.ok(text.startsWith("*.psd filter=lfs"));
  assert.ok(text.endsWith("*.bin binary\n"));
  assert.equal(text.match(/# BEGIN assetgrove/g)?.length, 1);
  assert.ok(!text.includes("*.png -text\n"));
});

test("init outside a Git work tree stops with git_required and writes nothing", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-nogit-")));
  temporary.push(dir);
  const result = await cli(initArgs(dir));
  assert.equal(result.code, 2);
  assert.equal(result.json.error.code, "git_required");
  assert.deepEqual(await readdir(dir), []);
});

test("init reports Git LFS steps, never commits and never runs git lfs install", async () => {
  const dir = tempDir();
  const result = await cli(initArgs(dir));
  assert.equal(result.code, 0, result.stderr);
  const lfs = result.json.steps.find((s) => s.id === "git-lfs")!;
  assert.ok(["done", "needs-person"].includes(lfs.status));
  if (lfs.status === "done") {
    const hooks = result.json.steps.find((s) => s.id === "git-lfs-install")!;
    assert.equal(hooks.status, "needs-person");
    assert.equal(
      result.json.steps.find((s) => s.id === "notice.lfs-metering")!.detail.includes("0.00 MiB"),
      true,
    );
  }
  assert.equal(gitOut(dir, "rev-list", "--all", "--count").trim(), "0");
  await assert.rejects(readFile(join(dir, ".git", "hooks", "pre-push")), { code: "ENOENT" });
});

test("with no git-lfs on PATH init gives a needs-person step", async () => {
  const dir = tempDir();
  // A git-lfs that always fails, first on PATH, stands for a missing install on every system
  // (node given a file that does not exist exits 1).
  const bin = tempDir();
  const fake = join(bin, process.platform === "win32" ? "git-lfs.exe" : "git-lfs");
  if (process.platform === "win32") copyFileSync(process.execPath, fake);
  else symlinkSync(process.execPath, fake);
  // Git looks in its exec-path before PATH (and Git for Windows' wrapper puts mingw64\\bin first),
  // so the failing git-lfs is also the only entry of GIT_EXEC_PATH: it wins on every system.
  const result = await cli(initArgs(dir), {
    PATH: [bin, process.env["PATH"] ?? ""].join(delimiter),
    GIT_EXEC_PATH: bin,
  });
  assert.equal(result.code, 0, result.stderr);
  const step = result.json.steps.find((s) => s.id === "git-lfs")!;
  assert.equal(step.status, "needs-person");
  assert.match(step.detail, /git-lfs\.com/);
  const notice = result.json.steps.find((s) => s.id === "notice.lfs-metering")!;
  assert.equal(notice.status, "notice");
  assert.match(notice.detail, /meters LFS storage and bandwidth/);
  assert.match(notice.detail, /cannot be measured/);
  assert.doesNotMatch(notice.detail, /MiB/);
});
