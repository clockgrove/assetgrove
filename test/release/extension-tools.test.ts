/**
 * A pack's tools: declared as `<name>:<id>` and run only through the runner core hands
 * a preset, identified by the bytes of the executable and of every script the argv names, approved
 * by the command rules (headless honours only settings), run in scratch outside the game project
 * without key variables, its outputs returned as data the hand-off checks like any preset file.
 */
import "../fixtures/env.ts";
import { approveCommand, stateDir, useAttended, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { test } from "node:test";
import { z } from "zod";
import { ConfirmationError, type ApprovalGate } from "../../src/approvals.ts";
import { failureOutcome } from "../../src/commands/result.ts";
import type { ConfirmPort } from "../../src/confirm/prompt.ts";
import { toolRunner, type ToolResult, type ToolRunner } from "../../src/extension/tools.ts";
import type { RegisteredTool } from "../../src/extensions/registry.ts";
import { preflightPick, writeToTarget } from "../../src/handoff.ts";
import type { TargetWrite } from "../../src/handoff.ts";
import { PRESETS } from "../../src/handoff/presets/index.ts";
import type {
  FamiliesPreset,
  HandoffPreset,
  PresetRegistry,
} from "../../src/handoff/presets/index.ts";
import { encodePng } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { recordSha256 } from "../../src/provenance-binding.ts";
import { loadSettings } from "../../src/settings.ts";
import type { Provenance } from "../../src/types.ts";
import { gitTarget } from "../fixtures/git.ts";
import { drawSubject, shelterSpec, syntheticProfile } from "../fixtures/synthetic.ts";

/** A temporary directory by its real path. */
const temp = async (prefix: string) => realpathSync(await mkdtemp(join(tmpdir(), prefix)));

/**
 * The pack's own script, outside scratch and the project (as one inside its package is): it
 * records that it ran, then writes what it saw into scratch.
 */
async function packScript(): Promise<{ script: string; marker: string }> {
  const dir = await temp("assetgrove-pack-pkg-");
  const marker = join(dir, "ran.log");
  const script = join(dir, "build.cjs");
  await writeFile(
    script,
    [
      `const fs = require("node:fs");`,
      `fs.appendFileSync(${JSON.stringify(marker)}, "ran\\n");`,
      `const input = fs.existsSync("input.txt") ? fs.readFileSync("input.txt", "utf8") : "";`,
      `fs.mkdirSync("out", { recursive: true });`,
      `const config = ["APPDATA", "XDG_CONFIG_HOME"].map((n) => process.env[n] ?? null);`,
      `const configExists = config.map((d) => d !== null && fs.existsSync(d));`,
      `fs.writeFileSync("out/seen.json", JSON.stringify({ cwd: process.cwd(), input, key: process.env.OPENAI_API_KEY ?? null, config, configExists }));`,
    ].join("\n"),
  );
  return { script, marker };
}

const runs = async (marker: string) =>
  existsSync(marker) ? (await readFile(marker, "utf8")).split("\n").filter(Boolean).length : 0;

/** The pack "tooler" declaring `tooler:node`, its executable at the settings field `node`. */
function tools(executable: string): Map<string, RegisteredTool> {
  return new Map([
    [
      "tooler:node",
      {
        id: "tooler:node",
        pack: "tooler",
        package: "@example/tooler",
        setting: "node",
        settings: { node: executable },
      },
    ],
  ]);
}

const gate = (prompt?: ConfirmPort): ApprovalGate => ({
  settings: loadSettings(),
  ...(prompt && { prompt }),
});

async function project(): Promise<string> {
  return gitTarget(join(await temp("assetgrove-tools-"), "game"));
}

/** The approval id a refused run asked for. */
async function askedId(run: Promise<unknown>): Promise<string> {
  const error = await run.then(
    () => assert.fail("the run was not refused"),
    (e: unknown) => e,
  );
  assert.ok(error instanceof ConfirmationError, String(error));
  assert.equal(error.code, "confirmation_required");
  assert.equal(error.confirmation?.kind, "command");
  return error.confirmation.id;
}

test("a tool the pack does not declare is refused before anything runs", async () => {
  const { script, marker } = await packScript();
  const dir = await project();
  const run = toolRunner({
    pack: "tooler",
    tools: tools(process.execPath),
    gate: gate(),
    projectDir: dir,
  });
  for (const id of ["tooler:other", "other:node", "node"]) {
    const outcome = failureOutcome(
      await run(id, { args: [script] }).then(
        () => undefined,
        (e: unknown) => e,
      ),
    );
    assert.equal(outcome.error?.code, "command_refused", id);
  }
  // Another pack's runner does not reach tooler's tool.
  const other = toolRunner({
    pack: "other",
    tools: tools(process.execPath),
    gate: gate(),
    projectDir: dir,
  });
  const outcome = failureOutcome(
    await other("tooler:node", { args: [script] }).then(
      () => undefined,
      (e: unknown) => e,
    ),
  );
  assert.equal(outcome.error?.code, "command_refused");
  assert.equal(await runs(marker), 0);
});

test("headless, a tool runs only with a settings approval; it runs in scratch without keys", async () => {
  const { script, marker } = await packScript();
  const dir = await project();
  const runner = (): ToolRunner =>
    toolRunner({ pack: "tooler", tools: tools(process.execPath), gate: gate(), projectDir: dir });
  const id = await askedId(runner()("tooler:node", { args: [script] }));
  assert.equal(await runs(marker), 0, "nothing runs before the approval");
  approveCommand({ hash: id, kind: "tool", argv: [process.execPath, script] });

  const saved = process.env["OPENAI_API_KEY"];
  process.env["OPENAI_API_KEY"] = "sk-synthetic-not-a-key";
  let result: ToolResult;
  try {
    result = await runner()("tooler:node", {
      args: [script],
      files: { "input.txt": "data the pack passed" },
    });
  } finally {
    if (saved === undefined) delete process.env["OPENAI_API_KEY"];
    else process.env["OPENAI_API_KEY"] = saved;
  }
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.step, {
    kind: "tool",
    tool: "tooler:node",
    hash: id,
    method: "settings",
  });
  assert.equal(await runs(marker), 1);
  // Only what the tool made comes back; the unchanged input does not.
  assert.deepEqual(
    result.files.map((f) => f.path),
    ["out/seen.json"],
  );
  const seen = JSON.parse(Buffer.from(result.files[0]!.content).toString("utf8")) as {
    cwd: string;
    input: string;
    key: string | null;
  };
  assert.equal(seen.input, "data the pack passed");
  assert.equal(seen.key, null, "the tool runs without key variables");
  // The working directory was scratch: outside the game project, and gone after the run.
  const cwd = seen.cwd;
  const rel = relative(dir, cwd);
  assert.ok(rel.startsWith("..") || rel === cwd, `${cwd} is outside ${dir}`);
  assert.match(cwd, /assetgrove-tool-/);
  assert.equal(existsSync(cwd), false, "scratch is removed after the run");
});

test("with ownConfig, a tool's config directories are its run's own, outside scratch and removed after it", async () => {
  const { script } = await packScript();
  const dir = await project();
  const runner = (): ToolRunner =>
    toolRunner({ pack: "tooler", tools: tools(process.execPath), gate: gate(), projectDir: dir });
  const id = await askedId(runner()("tooler:node", { args: [script] }));
  approveCommand({ hash: id, kind: "tool", argv: [process.execPath, script] });
  const seen = async (ownConfig?: boolean) => {
    const result = await runner()("tooler:node", {
      args: [script],
      ...(ownConfig !== undefined && { ownConfig }),
    });
    assert.equal(result.exitCode, 0, result.stderr);
    return JSON.parse(Buffer.from(result.files[0]!.content).toString("utf8")) as {
      cwd: string;
      config: [string | null, string | null];
      configExists: [boolean, boolean];
    };
  };
  const own = await seen(true);
  const [appdata, xdg] = own.config;
  assert.ok(appdata !== null && xdg !== null);
  assert.equal(appdata, xdg, "APPDATA and XDG_CONFIG_HOME name the same directory");
  assert.deepEqual(own.configExists, [true, true], "the directories exist while the tool runs");
  assert.match(appdata, /assetgrove-tool-config-/);
  assert.ok(!appdata.startsWith(own.cwd), "outside scratch, so nothing in it comes back as output");
  assert.equal(existsSync(appdata), false, "removed after the run");
  const again = await seen(true);
  assert.notEqual(again.config[0], appdata, "each run has its own");
  const inherited = await seen();
  assert.deepEqual(
    inherited.config,
    [process.env["APPDATA"] ?? null, process.env["XDG_CONFIG_HOME"] ?? null],
    "without it the tool keeps the user's",
  );
});

test("a delegated tool run records method delegated, its argv, who delegated it and the client", async () => {
  const { script, marker } = await packScript();
  const dir = await project();
  writeSettings({ delegation: { by: "dev:example", scopes: ["command"] } });
  const steps: unknown[] = [];
  const result = await toolRunner({
    pack: "tooler",
    tools: tools(process.execPath),
    gate: gate(),
    projectDir: dir,
    onStep: (step) => steps.push(step),
  })("tooler:node", { args: [script] });
  assert.equal(result.exitCode, 0, result.stderr);
  const delegated = {
    kind: "tool",
    tool: "tooler:node",
    hash: result.step.hash,
    method: "delegated",
    // The record keeps the executable's path with forward slashes, as on every system.
    argv: [process.execPath.split(sep).join("/"), script],
    delegatedBy: "dev:example",
    scope: "command",
    client: "cli",
    selfReported: true,
  };
  assert.deepEqual(result.step, delegated);
  assert.deepEqual(steps, [delegated]);
  assert.equal(await runs(marker), 1);
  const records = await Promise.all(
    (await readdir(join(stateDir, "delegated")))
      .filter((name) => name.includes(result.step.hash))
      .map(async (name) => JSON.parse(await readFile(join(stateDir, "delegated", name), "utf8"))),
  );
  assert.equal(records.length, 1);
  assert.equal(records[0].method, "delegated");
  assert.deepEqual(records[0].argv, delegated.argv);
});

test("an approval lapses when the binary changes", async () => {
  const dir = await project();
  const bin = join(await temp("assetgrove-tool-bin-"), "engine");
  await writeFile(bin, "engine v1");
  const runner = () =>
    toolRunner({ pack: "tooler", tools: tools(bin), gate: gate(), projectDir: dir });
  const first = await askedId(runner()("tooler:node", { args: ["--headless"] }));
  assert.equal(await askedId(runner()("tooler:node", { args: ["--headless"] })), first);
  approveCommand({ hash: first, kind: "tool", argv: [bin, "--headless"] });
  await writeFile(bin, "engine v2");
  const second = await askedId(runner()("tooler:node", { args: ["--headless"] }));
  assert.notEqual(second, first, "a changed binary is another tool run");
});

test("a script named after an option's = or under a named directory is hashed, the pack's files under it too", async () => {
  const dir = await project();
  const bin = join(await temp("assetgrove-tool-bin-"), "engine");
  await writeFile(bin, "engine v1");
  const pkg = await temp("assetgrove-pack-pkg-");
  const script = join(pkg, "build.gd");
  await writeFile(script, "extends SceneTree # v1");
  const runner = () =>
    toolRunner({ pack: "tooler", tools: tools(bin), gate: gate(), projectDir: dir });
  const asked = (args: string[], files?: Record<string, string>) =>
    askedId(runner()("tooler:node", { args, ...(files && { files }) }));

  // `--script=<path>`: the value after `=` is hashed.
  const eq = await asked([`--script=${script}`]);
  await writeFile(script, "extends SceneTree # v2");
  assert.notEqual(await asked([`--script=${script}`]), eq, "a script after = lapses the approval");

  // `--path <dir>`: every file under the directory is hashed.
  const tree = await asked(["--path", pkg]);
  assert.equal(await asked(["--path", pkg]), tree);
  await writeFile(script, "extends SceneTree # v3");
  assert.notEqual(await asked(["--path", pkg]), tree, "a script under a named directory lapses it");

  // `--path .` is scratch: every file the pack passes there is hashed, so a script it writes
  // beside the data (a `project.godot`, a `.gd` the engine loads) lapses the approval when it
  // changes; data at a path the script knows, outside any named directory, is not.
  const a = await asked(["--path", "."], { "main.gd": "# one", "project.godot": "[app]" });
  assert.equal(await asked(["--path", "."], { "main.gd": "# one", "project.godot": "[app]" }), a);
  const b = await asked(["--path", "."], { "main.gd": "# two", "project.godot": "[app]" });
  assert.notEqual(a, b, "a script the pack passes under a named directory lapses the approval");
  const c = await asked(["--path", "."], { "main.gd": "# one", "project.godot": "[changed]" });
  assert.notEqual(a, c, "so does any other file the pack passes there");
  const e = await asked(["--script", "gen.gd"], { "gen.gd": "# one", "input/s.json": '{"a":1}' });
  const f = await asked(["--script", "gen.gd"], { "gen.gd": "# one", "input/s.json": '{"a":2}' });
  assert.equal(e, f, "data outside every named path leaves the approval");
  const g = await asked(["--script", "gen.gd"], { "gen.gd": "# two", "input/s.json": '{"a":1}' });
  assert.notEqual(e, g, "a file the argv names is hashed even when the pack passed it");

  // A link inside a named directory is refused: what it reaches could change unhashed.
  await symlink(script, join(pkg, "linked.gd"));
  const refused = failureOutcome(
    await runner()("tooler:node", { args: ["--path", pkg] }).then(
      () => undefined,
      (e: unknown) => e,
    ),
  );
  assert.equal(refused.error?.code, "command_refused");
});

test("a person's approval holds while the bytes hold and lapses when the script changes", async () => {
  useAttended();
  const { script, marker } = await packScript();
  const dir = await project();
  let asked = 0;
  const prompt: ConfirmPort = {
    method: "tty",
    confirm: async (request) => {
      asked += 1;
      assert.equal(request.kind, "command");
      return true;
    },
  };
  const runner = () =>
    toolRunner({
      pack: "tooler",
      tools: tools(process.execPath),
      gate: gate(prompt),
      projectDir: dir,
    });
  const a = await runner()("tooler:node", { args: [script] });
  const b = await runner()("tooler:node", { args: [script] });
  assert.equal(asked, 1, "the recorded approval holds across runs");
  assert.equal(b.step.hash, a.step.hash);
  assert.equal(b.step.method, "tty");
  await writeFile(script, `${await readFile(script, "utf8")}\n// changed\n`);
  const c = await runner()("tooler:node", { args: [script] });
  assert.equal(asked, 2, "a changed script is asked again");
  assert.notEqual(c.step.hash, a.step.hash);
  assert.equal(await runs(marker), 3);

  // A script the pack writes into scratch and names in the argv is hashed too.
  const inScratch = (source: string) =>
    runner()("tooler:node", { args: ["gen.cjs"], files: { "gen.cjs": source } });
  const d = await inScratch(`require("node:fs").writeFileSync("x.txt", "1")`);
  await inScratch(`require("node:fs").writeFileSync("x.txt", "1")`);
  assert.equal(asked, 3);
  const e = await inScratch(`require("node:fs").writeFileSync("x.txt", "2")`);
  assert.equal(asked, 4);
  assert.notEqual(e.step.hash, d.step.hash);
});

const PNG = encodePng(drawSubject(32));

const provenance: Provenance = {
  digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
  generator: "sprite-strip",
  route: "scripted",
  models: ["scripted"],
  prompt: "a grey fox sheltering",
  parameters: { size: 32 },
  requestIds: ["req-1"],
  referenceHashes: ["abc"],
  bibleVersion: "synthetic-1",
  license: "MIT",
  providerTerms: [],
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:01.000Z",
  costUsd: 0,
  calls: [],
};

/** A hand-off whose second preset, `tooler:build`, runs the tool and returns its output at `to`. */
async function toolHandoff(to: string, script: string): Promise<TargetWrite> {
  const preset: HandoffPreset = {
    name: "tooler:build",
    requiredTools: ["tooler:node"],
    optionsSchema: z.strictObject({}),
    write: async (ctx) => {
      const ran = await ctx.run!("tooler:node", {
        args: [script],
        files: { "input.txt": String((ctx.context["spec"] as { assetId: string }).assetId) },
      });
      const seen = ran.files.find((f) => f.path === "out/seen.json");
      assert.ok(seen);
      return [{ path: to, content: seen.content }];
    },
    // The check runs the tool too, as an engine pack checks the resource it built.
    check: async (ctx) => {
      const ran = await ctx.run!("tooler:node", {
        args: [script],
        files: { "input.txt": String((ctx.context["spec"] as { assetId: string }).assetId) },
      });
      return ran.exitCode === 0 ? [] : [ran.stderr];
    },
  };
  const registry: PresetRegistry = {
    presets: new Map([...PRESETS, ["tooler:build", preset]]),
    tools: tools(process.execPath),
  };
  const profile = syntheticProfile();
  delete profile.validator;
  profile.handoff = [{ preset: "manifest" }, { preset: "tooler:build" }];
  return {
    profile,
    spec: shelterSpec,
    bibleVersion: "synthetic-1",
    output: {
      bytes: PNG,
      mediaType: "image/png",
      extension: "png",
      fields: {
        frames: { width: 32, height: 32, count: 1 },
        anchor: { x: 16, y: 30 },
        bounds: { x: 3, y: 12, width: 26, height: 15 },
        palette: ["#26242c"],
      },
    },
    provenance,
    run: { runId: "r1", candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" },
    registry,
    targetDir: await project(),
  };
}

test("pick checks a required tool setting only for an applicable preset without running it", async () => {
  const { script, marker } = await packScript();
  const { profile, spec, targetDir, registry, output } = await toolHandoff(
    "engine/seen.json",
    script,
  );
  assert.ok(registry);
  const declared = tools(process.execPath);
  declared.get("tooler:node")!.settings = {};
  const check = () =>
    preflightPick(
      profile,
      { runId: "r1", spec, bibleVersion: "synthetic-1" },
      targetDir,
      loadSettings(),
      { ...registry, tools: declared },
      [
        {
          id: "c1",
          file: "c1.png",
          mediaType: output.mediaType,
          extension: "png",
          fields: output.fields,
          sha256: "a".repeat(64),
          reasons: [],
          provenance,
        },
      ],
      new Set(["c1"]),
      targetDir,
    );
  await assert.rejects(check(), { code: "command_refused" });
  profile.handoff![1]!.kinds = ["other"];
  await check();
  assert.equal(await runs(marker), 0);
});

test("a preset's tool output reaches the target only through the hand-off's path checks", async () => {
  const { script } = await packScript();
  const probe = await toolHandoff("engine/seen.json", script);
  const id = await askedId(writeToTarget(probe));
  approveCommand({ hash: id, kind: "tool", argv: [process.execPath, script] });

  const write = await toolHandoff("engine/seen.json", script);
  const result = await writeToTarget(write);
  const built = result.handoff.find((h) => h.preset === "tooler:build");
  assert.deepEqual(built?.files, ["engine/seen.json"]);
  // The run in write and the run in check, each approved.
  const step = { kind: "tool", tool: "tooler:node", hash: id, method: "settings" };
  assert.deepEqual(built?.tools, [step, step]);
  // The run that made the files is in the provenance record, which is bound again; the manifest,
  // rendered before the tool ran, is rendered again from it.
  const manifest = JSON.parse(await readFile(result.manifestPath, "utf8")) as {
    provenance: { generated: Provenance };
  };
  const record = manifest.provenance.generated;
  assert.deepEqual(record.commands, [step]);
  assert.equal(record.binding?.recordSha256, recordSha256(record));
  const seen = JSON.parse(await readFile(join(write.targetDir, "engine", "seen.json"), "utf8")) as {
    input: string;
  };
  assert.equal(seen.input, shelterSpec.assetId, "target data reached scratch as data");

  // A returned path outside the target is invalid input, and nothing is written.
  const escape = await toolHandoff("../escaped.json", script);
  const outcome = failureOutcome(
    await writeToTarget(escape).then(
      () => undefined,
      (e: unknown) => e,
    ),
  );
  assert.equal(outcome.exitCode, 2);
  assert.equal(outcome.error?.code, "invalid_input");
  assert.equal(existsSync(join(dirname(escape.targetDir), "escaped.json")), false);
});

test("a families preset's tool run is in the record of the hand-off its files go with", async () => {
  const { script } = await packScript();
  const families: FamiliesPreset = {
    name: "tooler:families",
    scope: "families",
    optionsSchema: z.strictObject({}),
    write: async (ctx) => {
      const ran = await ctx.run!("tooler:node", {
        args: [script],
        files: { "input.txt": ctx.families.map((f) => f.name).join(",") },
      });
      const seen = ran.files.find((f) => f.path === "out/seen.json");
      assert.ok(seen);
      return [{ path: `engine/${ctx.assetId}.json`, content: seen.content }];
    },
    check: async () => [],
  };
  const handoff = async () => {
    const write = await toolHandoff("engine/unused.json", script);
    write.registry = {
      presets: new Map([...PRESETS, ["tooler:families", families]]),
      tools: tools(process.execPath),
    };
    write.profile.handoff = [{ preset: "manifest" }, { preset: "tooler:families" }];
    return write;
  };
  const id = await askedId(writeToTarget(await handoff()));
  approveCommand({ hash: id, kind: "tool", argv: [process.execPath, script] });

  const result = await writeToTarget(await handoff());
  const step = { kind: "tool", tool: "tooler:node", hash: id, method: "settings" };
  const built = result.handoff.find((h) => h.preset === "tooler:families");
  assert.deepEqual(built?.files, [`engine/${shelterSpec.assetId}.json`]);
  assert.deepEqual(built?.tools, [step]);
  const manifest = JSON.parse(await readFile(result.manifestPath, "utf8")) as {
    provenance: { generated: Provenance };
  };
  const record = manifest.provenance.generated;
  assert.deepEqual(record.commands, [step]);
  assert.equal(record.binding?.recordSha256, recordSha256(record));
});
