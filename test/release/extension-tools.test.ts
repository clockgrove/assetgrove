/**
 * A pack's tools: declared as `<name>:<id>` and run only through the runner core hands
 * a preset, identified by the bytes of the executable and of every script the argv names, approved
 * by the command rules (headless honours only settings), run in scratch outside the game project
 * without key variables, its outputs returned as data the hand-off checks like any preset file.
 */
import "../fixtures/env.ts";
import { approveCommand, stateDir, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { test } from "node:test";
import { z } from "zod";
import { ConfirmationError, type ApprovalGate } from "../../src/approvals.ts";
import { failureOutcome } from "../../src/commands/result.ts";
import type { ConfirmPort } from "../../src/confirm/prompt.ts";
import { toolRunner, type ToolResult, type ToolRunner } from "../../src/extension/tools.ts";
import type { RegisteredTool } from "../../src/extensions/registry.ts";
import { writeToTarget } from "../../src/handoff.ts";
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
