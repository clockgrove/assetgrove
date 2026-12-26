/**
 * extensions add: the version whose api core loads, installed with the lockfile's
 * package manager, one settings change folding the cap options, and the pack's setup once that is
 * accepted; refusals before anything is installed, and an unlisted install when no one accepts.
 */
import "../fixtures/env.ts";
import { settingsPath, useAttended, useHeadless } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { cp, readFile, readdir, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { confirmCommand } from "../../src/commands/confirm.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { addExtension } from "../../src/commands/extensions.ts";
import { failureOutcome } from "../../src/commands/result.ts";
import { chooseVersion, installCommand, shellLine } from "../../src/extensions/add.ts";
import type { AddDeps } from "../../src/commands/extensions.ts";
import type { ConfirmPort, ConfirmRequest } from "../../src/confirm/prompt.ts";
import { loadSettings } from "../../src/settings.ts";
import { writeProjectFiles } from "../../src/init.ts";
import { cli } from "../../src/testing/cli.ts";
import { connectMcp } from "../../src/testing/mcp.ts";
import { Client } from "@modelcontextprotocol/client";

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;

const PKG = "@clockgrove/assetgrove-switch";
const BODY = Buffer.from("switch model bytes");
const SHA = createHash("sha256").update(BODY).digest("hex");
const home = process.cwd();
let project = "";
let server: Server;
let base = "";

const published = (api: number, peer = ">=0.2.0", extra: Doc = {}) => ({
  peerDependencies: { "@clockgrove/assetgrove": peer },
  assetgrove: { api, entry: "./index.js" },
  ...extra,
});

/** The registry's documents by package; anything else is a 404. */
const registry: Record<string, Doc> = {
  [PKG]: {
    versions: {
      "0.1.0": published(1),
      "1.0.0": published(3, ">=0.2.0", {
        assetgrove: { api: 3, entry: "./index.js", allowBuilds: ["native-a", "native-b"] },
      }),
      "1.3.0": published(3, ">=0.2.0", {
        assetgrove: { api: 3, entry: "./index.js", allowBuilds: ["a b"] },
      }),
      "1.1.0": published(3, ">=0.2.0", { deprecated: "broken" }),
      "2.0.0": published(3, ">=99.0.0"),
      "1.2.0-beta.1": published(3),
    },
  },
  "@clockgrove/assetgrove-old": { versions: { "0.1.0": published(1) } },
  "@clockgrove/assetgrove-builds": {
    versions: {
      "1.0.0": published(3, ">=0.2.0", { assetgrove: { api: 3, allowBuilds: "sharp" } }),
    },
  },
};
// A package outside core's packs that declares a matching api: extensions add still refuses it.
registry["@other/pack"] = registry[PKG]!;

const fakeFetch = (async (url: string | URL) => {
  const name = decodeURIComponent(String(url).split("/").pop() ?? "");
  const doc = registry[name];
  return doc === undefined
    ? new Response("{}", { status: 404 })
    : new Response(JSON.stringify(doc), { status: 200 });
}) as typeof fetch;

const pin = (path: string, sha256: string) => ({
  urls: [`${base}/model`],
  version: "v1",
  sha256,
  path,
});

/** A package manager that writes the pack into node_modules, as `pnpm add` would. */
const installs: string[][] = [];
const fakeRun: AddDeps["run"] = async (argv, cwd) => {
  installs.push([...argv]);
  const version = argv.at(-1)!.split("@").at(-1)!;
  const dir = join(cwd, "node_modules", ...PKG.split("/"));
  await mkdir(dir, { recursive: true });
  const manifest = {
    name: PKG,
    version,
    type: "module",
    ...published(3),
    assetgrove: {
      api: 3,
      entry: "./index.js",
      downloads: [{ path: "switch/model.bin", bytes: BODY.length }],
    },
  };
  await writeFile(join(dir, "package.json"), JSON.stringify(manifest));
  await writeFile(join(dir, "pins.json"), JSON.stringify([pin("switch/model.bin", SHA)]));
  // The pins are read at setup time, so a test can change them after the module is imported.
  await writeFile(
    join(dir, "index.js"),
    `import { readFileSync } from "node:fs";\nexport default { api: 3, name: "switch", async setup(ctx) { for (const p of JSON.parse(readFileSync(new URL("./pins.json", import.meta.url), "utf8"))) await ctx.download(p); return {}; } };\n`,
  );
  return { status: 0, stderr: "" };
};
// Core's version is pinned: a pre-release core (as main is before a release) also takes pre-release packs.
const deps: AddDeps = { fetch: fakeFetch, run: fakeRun, core: "1.0.0" };

before(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { "content-length": String(BODY.length) }).end(BODY);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  project = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-ext-add-")));
  await writeFile(join(project, "package.json"), JSON.stringify({ name: "a-game", private: true }));
  await writeFile(join(project, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  process.chdir(project);
});
after(async () => {
  process.chdir(home);
  server.close();
  await rm(project, { recursive: true, force: true });
});

const read = (): string => readFileSync(settingsPath, "utf8");

async function add(args: Doc, prompt?: ConfirmPort, events?: Doc[], with_: AddDeps = deps) {
  const ctx = {
    settings: loadSettings(),
    log: () => {},
    ...(prompt && { prompt }),
    ...(events && { events: (e: Doc) => void events.push(e) }),
  };
  return addExtension({ name: "switch", ...args } as never, ctx, with_).catch(failureOutcome);
}

test("an unknown name, no matching version or a bad option exits 2 naming it before anything is installed", async () => {
  useAttended();
  const bytes = read();
  const unknown = await add({ name: "nosuch" });
  assert.equal(unknown.exitCode, 2);
  assert.equal(unknown.error?.code, "extension_unavailable");
  assert.match(unknown.error!.message, /@clockgrove\/assetgrove-nosuch/);
  const old = await add({ name: "old" });
  assert.equal(old.error?.code, "extension_refused");
  assert.match(old.error!.message, /assetgrove-old/);
  const builds = await add({ name: "builds" });
  assert.equal(builds.error?.code, "extension_refused");
  assert.match(
    builds.error!.message,
    /\(1\.0\.0\) declares an assetgrove\.allowBuilds that is not/,
  );
  for (const name of ["@other/pack", "other/pack"]) {
    const other = await add({ name });
    assert.equal(other.error?.code, "invalid_input", name);
    assert.match(other.error!.message, /not one of core's packs/);
  }
  const option = await add({ limit: ["usd=5"] });
  assert.equal(option.exitCode, 2);
  assert.deepEqual(installs, []);
  assert.equal(read(), bytes);
});

test("a final core passes over a pre-release pack; a pre-release core takes the newest one that loads", async () => {
  assert.equal((await chooseVersion("switch", PKG, fakeFetch, "1.0.0")).version, "1.0.0");
  assert.equal(
    (await chooseVersion("switch", PKG, fakeFetch, "1.0.0-rc.1")).version,
    "1.2.0-beta.1",
  );
});

test("headless or pending confirmation leaves the pack installed and unlisted, and says so", async () => {
  useHeadless();
  const headless = await add({});
  assert.equal(headless.exitCode, 8);
  const pnpmAdd = [
    ...["pnpm", "add", "-D", "--allow-build", "native-a", "--allow-build", "native-b"],
    `${PKG}@1.0.0`,
  ];
  assert.deepEqual(installs, [pnpmAdd]);
  assert.deepEqual(installCommand("npm", PKG, "1.0.0", ["x"]), [
    "npm",
    "install",
    "-D",
    `${PKG}@1.0.0`,
  ]);
  const f = headless.fields as Doc;
  assert.deepEqual(f["installCommand"], pnpmAdd);
  assert.deepEqual(f["allowedBuilds"], ["native-a", "native-b"]);
  assert.deepEqual(
    [f["package"], f["version"], f["api"], f["packageManager"], f["installed"]],
    [PKG, "1.0.0", 3, "pnpm", true],
  );
  assert.deepEqual(f["settings"]["written"], []);
  assert.equal(f["settings"]["confirmation"], null);
  assert.deepEqual(
    f["steps"].map((s: Doc) => [s.step, s.outcome]),
    [
      ["install", "done"],
      ["settings", "declined"],
      ["setup", "skipped"],
    ],
  );
  assert.equal(f["totalBytes"], BODY.length);
  assert.equal(JSON.parse(read())["extensions"]?.length ?? 0, 0);

  useAttended();
  const pending = await add({ runUsd: 4 });
  assert.equal(pending.error?.code, "confirmation_required");
  const p = pending.fields as Doc;
  assert.equal(p["installed"], true, "already installed at 1.0.0");
  assert.equal(p["steps"][0].outcome, "skipped");
  assert.equal(p["settings"]["confirmation"].id, pending.error!.confirmation!.id);
  assert.equal(
    p["settings"]["confirmation"].command,
    `assetgrove confirm ${p["settings"]["confirmation"].id}`,
  );
  assert.equal(p["steps"][1].outcome, "waiting");

  const declined = await add(
    {},
    { method: "elicitation", confirm: async () => false, edit: async () => undefined },
  );
  assert.equal(declined.error?.code, "confirmation_declined");
  assert.equal(JSON.parse(read())["extensions"]?.length ?? 0, 0);

  // A build the project's pnpm-workspace.yaml decides is left to it: core adds no flag of its own.
  useHeadless();
  await rm(join(project, "node_modules"), { recursive: true, force: true });
  await writeFile(join(project, "pnpm-workspace.yaml"), "allowBuilds:\n  native-c: false\n");
  const decided = await add({});
  assert.deepEqual(installs.at(-1), pnpmAdd);
  assert.deepEqual((decided.fields as Doc)["installCommand"], pnpmAdd);
  await rm(join(project, "pnpm-workspace.yaml"));
});

test("one accepted form writes the caps, the limit and the pack, then setup runs with progress", async () => {
  useAttended();
  const asked: ConfirmRequest[] = [];
  const form: ConfirmPort = {
    method: "elicitation",
    confirm: async () => true,
    edit: async (request) => {
      asked.push(request);
      return {};
    },
  };
  const events: Doc[] = [];
  const r = await add(
    { runUsd: 3, limits: [{ provider: "scripted", kind: "prepaid", usd: 50 }] },
    form,
    events,
  );
  assert.equal(r.exitCode, 0, JSON.stringify(r.error));
  assert.equal(asked.length, 1);
  const change = asked[0]!.body!["change"] as Doc;
  assert.equal(change["caps"].runUsd, 3);
  assert.deepEqual(change["limits"], [
    { provider: "scripted", limit: { kind: "prepaid", usd: 50, acceptUnlimited: false } },
  ]);
  assert.equal(asked[0]!.details["extensions"], `${PKG}@1.0.0`);
  const doc = JSON.parse(read()) as Doc;
  assert.deepEqual(doc["extensions"], [PKG]);
  assert.equal(doc["caps"]["runUsd"], 3);
  const f = r.fields as Doc;
  assert.ok(f["settings"]["written"].includes(`extensions.${PKG}`));
  assert.equal(f["setup"].length, 1);
  const [record] = f["setup"] as Doc[];
  assert.deepEqual(
    [record!.file, record!.bytes, record!.sha256],
    ["switch/model.bin", BODY.length, SHA],
  );
  assert.equal(typeof record!.seconds, "number");
  assert.equal(f["totalBytes"], BODY.length);
  assert.deepEqual(events.at(-1), {
    event: "progress",
    extension: "switch",
    file: "switch/model.bin",
    downloaded: BODY.length,
    total: BODY.length,
  });

  // extensions lists the declared size; setup --json writes progress events as JSON lines.
  const listed = await cli(["extensions", "--json"]);
  const pack = (JSON.parse(listed.stdout) as Doc)["extensions"].find((e: Doc) => e.package === PKG);
  assert.deepEqual(pack.downloads, [{ path: "switch/model.bin", bytes: BODY.length }]);
  await rm(record!.path);
  const setup = await cli(["extensions", "setup", "switch", "--json"]);
  assert.equal(setup.code, 0, setup.stderr);
  const lines = setup.stderr.split("\n").filter((l) => l.startsWith("{"));
  assert.deepEqual(JSON.parse(lines.at(-1)!), events.at(-1));
  assert.equal((JSON.parse(setup.stdout) as Doc)["totalBytes"], BODY.length);
  await rm(record!.path);
  const terminal = await cli(["extensions", "setup", "switch"]);
  assert.ok(terminal.stderr.split("\n").some((l) => l.startsWith("[switch] switch/model.bin")));

  const again = await add({}, form);
  assert.equal(again.exitCode, 0);
  assert.equal((again.fields as Doc)["steps"][1].outcome, "skipped");
  assert.equal((again.fields as Doc)["setup"][0].seconds, 0);
});

test("the extensions_add tool takes the name and settings change's options, and refuses as the CLI does", async () => {
  const client = new Client({ name: "assetgrove-ext-add-test", version: "0.0.0" });
  await connectMcp(client);
  try {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "extensions_add")!;
    for (const arg of ["name", "runUsd", "limits", "acknowledgeHolds", "acknowledgeBlobs"])
      assert.ok(arg in (tool.inputSchema.properties ?? {}), arg);
    assert.equal("runsArchive" in (tool.inputSchema.properties ?? {}), false);
    const refused = await client.callTool({
      name: "extensions_add",
      arguments: { name: "Not A Name" },
    });
    const cliRefused = await cli(["extensions", "add", "Not A Name", "--json"]);
    assert.equal(cliRefused.code, 2);
    assert.deepEqual(refused.structuredContent, JSON.parse(cliRefused.stdout));
  } finally {
    await client.close();
  }
});

test("a failed install or a setup failing part-way still reports what happened", async () => {
  useAttended();
  const form: ConfirmPort = {
    method: "elicitation",
    confirm: async () => true,
    edit: async () => ({}),
  };
  await rm(join(project, "node_modules"), { recursive: true, force: true });
  const pnpmText = [
    " WARN  ...",
    "  ╰─▶ Ignored build scripts: cbor-extract@2.2.3, native-a@1.0.0, sharp@0.33.5,",
    "      @scope/x@1.0.0, sharp@0.34.0",
    '  help: Run "pnpm approve-builds" to pick which dependencies should be allowed to run scripts.',
  ].join("\n");
  const failing: AddDeps = {
    ...deps,
    run: async () => ({ status: 1, stderr: pnpmText }),
  };
  const broken = await add({}, form, undefined, failing);
  assert.equal(broken.exitCode, 4);
  assert.equal(broken.error?.code, "install_failed");
  const step = (broken.fields as Doc)["steps"][0];
  assert.deepEqual(step.ignoredBuilds, ["cbor-extract", "native-a", "sharp", "@scope/x"]);
  assert.deepEqual(step.allowCommand, [
    ...["pnpm", "add", "-D", "--allow-build", "native-a", "--allow-build", "native-b"],
    ...["--allow-build", "cbor-extract", "--allow-build", "sharp"],
    ...["--allow-build", "@scope/x", `${PKG}@1.0.0`],
  ]);
  assert.match(step.reason, / run pnpm add -D .* --allow-build cbor-extract --allow-build sharp /);
  // The reason's command runs as pasted into a shell: an argument with a shell character is quoted.
  assert.equal(shellLine(["pnpm", "add", "!x", "it's"]), `pnpm add '!x' 'it'\\''s'`);
  const b = broken.fields as Doc;
  assert.deepEqual(
    [b["package"], b["version"], b["packageManager"], b["installed"]],
    [PKG, "1.0.0", "pnpm", false],
  );
  assert.deepEqual(
    b["steps"].map((s: Doc) => [s.step, s.outcome]),
    [
      ["install", "failed"],
      ["settings", "skipped"],
      ["setup", "skipped"],
    ],
  );

  // The second download's pin is wrong: the first file's record is still in the result.
  await fakeRun(["pnpm", "add", "-D", `${PKG}@1.0.0`], project);
  await writeFile(
    join(project, "node_modules", ...PKG.split("/"), "pins.json"),
    JSON.stringify([pin("switch/model.bin", SHA), pin("switch/bad.bin", "0".repeat(64))]),
  );
  const partial = await add({}, form);
  assert.notEqual(partial.exitCode, 0);
  const p = partial.fields as Doc;
  assert.equal(p["steps"].at(-1).outcome, "failed");
  assert.deepEqual(
    p["setup"].map((r: Doc) => r.file),
    ["switch/model.bin"],
  );
  assert.equal(p["totalBytes"], BODY.length);
});

for (const name of ["godot", "icons", "tiles"])
  test(`extensions add ${name} installs and refreshes its shipped skill alongside init`, async (t) => {
    useAttended();
    const directory = realpathSync(await mkdtemp(join(tmpdir(), "pack-skill-")));
    process.chdir(directory);
    t.after(async () => {
      process.chdir(project);
      await rm(directory, { recursive: true, force: true });
    });
    await writeProjectFiles({ directory, world: "Synthetic world" });
    const skill = `assetgrove-${name}`;
    const pkg = `@clockgrove/${skill}`;
    const dir = join(directory, "node_modules", pkg);
    const source = join(home, "packages", skill, "skills", skill);
    const file = join(dir, "skills", skill, "SKILL.md");
    const prompt: ConfirmPort = {
      method: "elicitation",
      confirm: async () => true,
      edit: async () => ({}),
    };
    // Only registry, package manager and plugin entry are fixtures. Copy real shipped guidance.
    let version = "1.0.0";
    const install = (port?: ConfirmPort) =>
      add({ name }, port, undefined, {
        core: "1.0.0",
        fetch: async () => Response.json({ versions: { [version]: published(3) } }),
        run: async () => {
          await cp(source, join(dir, "skills", skill), { recursive: true });
          await writeFile(
            join(dir, "package.json"),
            JSON.stringify({ name: pkg, version, type: "module", ...published(3) }),
          );
          await writeFile(join(dir, "index.js"), `export default {api:3,name:"${name}"};`);
          if (version === "1.0.0") await writeFile(file, "older guidance");
          return { status: 0, stderr: "" };
        },
      });
    if (name === "icons") {
      const pending = await install();
      assert.equal(pending.exitCode, 8);
      const { id, resumeCommand } = (pending.fields as Doc)["settings"].confirmation;
      assert.equal(resumeCommand, "assetgrove extensions add icons");
      assert.ok(pending.error?.message.includes(resumeCommand));
      const confirmed = await runCommand(
        confirmCommand,
        { id },
        {
          settings: loadSettings(),
          log: () => {},
          prompt: { method: "tty", confirm: async () => true },
        },
      );
      assert.equal(confirmed.exitCode, 0, confirmed.error?.message);
    }
    for (version of ["1.0.0", "1.1.0", "1.1.0"]) {
      const result = await install(name === "icons" ? undefined : prompt);
      assert.equal(result.exitCode, 0, result.error?.message);
      for (const root of [".agents/skills", ".claude/skills"]) {
        const target = join(directory, root);
        assert.deepEqual(
          (await readdir(target)).sort(),
          ["assetgrove", "assetgrove-art-direction", "assetgrove-make", skill].sort(),
        );
        const path = join(target, skill, "SKILL.md");
        assert.deepEqual(await readFile(path), await readFile(file));
        if (version === "1.1.0") await writeFile(path, "local edit");
      }
    }
  });
