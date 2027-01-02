import "../fixtures/command-directory.ts";
import "../fixtures/env.ts";
import { approve, approveProfile, settingsPath, writeSettings } from "../fixtures/env.ts";
import { answeredRunning } from "../fixtures/held-call.ts";
import assert from "node:assert/strict";
import { cli } from "../../src/testing/cli.ts";
import { execFileSync } from "node:child_process";
import { cp, rename, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { cpSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { connectMcp } from "../../src/testing/mcp.ts";
import { commands } from "../../src/commands/registry.ts";
import { requireConfirmation } from "../../src/confirm/index.ts";
import { loadAsset, locateAsset } from "../../src/library/actions.ts";
import { acceptRequest, readProposal } from "../../src/library/suggestions.ts";
import { loadSettings } from "../../src/settings.ts";
import { sha256Hex } from "../../src/library/canonical.ts";
import {
  appendAnnotation,
  appendVersion,
  emptyReview,
  writeReview,
} from "../../src/library/review.ts";
import { DIGITAL_SOURCE_TYPES, embedDigitalSourceType } from "../../src/metadata.ts";

import { flagName } from "../../src/commands/runner.ts";
import type { CommandSpec } from "../../src/commands/types.ts";
import { BIBLE_PRESETS, serializeBible } from "../../src/bible.ts";
import { createRaster, decodeImage, encodePng, setPixel } from "../../src/image/raster.ts";
import type { TargetProfile } from "../../src/types.ts";
import { fernAseprite } from "../../src/testing/index.ts";
import { sampleProfile } from "../../src/testing/samples.ts";
import { AUDIO_SCRIPT, audioProject, cleanAudioProjects } from "../fixtures/audio-project.ts";
import { toneWav } from "../fixtures/wav.ts";
import { newCard, writeCard } from "../../src/library/card.ts";
import { GAME, fixtureLibrary } from "../fixtures/library.ts";
import { bareGitTarget, git, gitTarget } from "../fixtures/git.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";
import { lodModel } from "../fixtures/lod.ts";
import { drawing } from "../fixtures/painted-script.ts";
import { quadrupedTemplate, syntheticQuadruped, walkGait } from "../fixtures/quadruped.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import { syntheticStrip } from "../fixtures/strip.ts";
import {
  PALETTE,
  drawSubject,
  shelterSpec,
  syntheticProfile,
  syntheticWorld,
  writeStyleBible,
  syntheticBibleMd,
} from "../fixtures/synthetic.ts";

type Args = Record<string, unknown>;
type Doc = Record<string, unknown>;

const root = fileURLToPath(new URL("../..", import.meta.url));
const synthetic = fileURLToPath(new URL("../fixtures/synthetic.ts", import.meta.url));
const raster = fileURLToPath(new URL("../../src/image/raster.ts", import.meta.url));
const LOOKDEV_SCRIPT = fileURLToPath(new URL("../fixtures/lookdev-script.ts", import.meta.url));
const ANIMATION_SCRIPT = fileURLToPath(new URL("../fixtures/animation-script.ts", import.meta.url));
const TURNAROUND_SCRIPT = fileURLToPath(
  new URL("../fixtures/turnaround-script.ts", import.meta.url),
);
const PHOTO_VIEW_SCRIPT = fileURLToPath(
  new URL("../fixtures/photo-view-script.ts", import.meta.url),
);
approve(LOOKDEV_SCRIPT, ANIMATION_SCRIPT, TURNAROUND_SCRIPT, PHOTO_VIEW_SCRIPT);
const temporary: string[] = [];
const clients: Client[] = [];

after(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await cleanAudioProjects();
  await Promise.all(temporary.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), prefix)));
  temporary.push(dir);
  return dir;
}

delete process.env["VERCEL_AI_GATEWAY_API_KEY"];

async function connect(options: Parameters<typeof connectMcp>[1]) {
  const client = new Client({ name: "assetgrove-mcp-test", version: "0.0.0" });
  await connectMcp(client, options);
  clients.push(client);
  return client;
}

const spec = (tool: string): CommandSpec => commands.find((c) => c.tool === tool)!;

/** A tool call's arguments as the command line of its command, with the server's script and --json. */
function commandLine(command: CommandSpec, args: Args, script: string): string[] {
  const positionals = new Set((command.positionals ?? []).map((p) => p.name));
  const argv = [command.name];
  for (const p of command.positionals ?? []) {
    const value = args[p.name];
    if (Array.isArray(value)) argv.push(...value.map(String));
    else if (value !== undefined) argv.push(String(value));
  }
  for (const [name, value] of Object.entries(args)) {
    if (positionals.has(name)) continue;
    if (value === true) argv.push(`--${flagName(name)}`);
    else if (Array.isArray(value)) for (const v of value) argv.push(`--${flagName(name)}`, v);
    else if (typeof value === "object" && value !== null)
      argv.push(`--${flagName(name)}`, JSON.stringify(value));
    else argv.push(`--${flagName(name)}`, String(value));
  }
  if ("providerScript" in command.input.properties) argv.push("--provider-script", script);
  return [...argv, "--json"];
}

/**
 * What legitimately differs between two runs of one command: run IDs, times, random seeds, signed
 * C2PA manifests and what hashes them.
 */
function normalise(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value)
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, "<time>")
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]+/g, "<run>")
      .replace(/"(durationMs|elapsedMs|latencyMs|seed)":\d+(\.\d+)?/g, '"$1":0')
      // Plan and prune report digests cover their creation times.
      .replace(/"digest":"[0-9a-f]{64}"/g, '"digest":"<digest>"')
      .replace(/"report":"[0-9a-f]{64}"/g, '"report":"<report>"')
      // A signed image's bytes: its C2PA manifest holds random identifiers and a fresh signature.
      .replace(/("version":\d+,"sha256":)"[0-9a-f]{64}"/g, '$1"<signed>"')
      // An annotation's id hashes its creation time.
      .replace(/#[0-9a-f]{16}/g, "#<annotation>")
      // A scripted request's index is its arrival order, which concurrent calls may swap
      // between two runs, as identity eval's two identical cases do; the kind of request stays.
      .replace(/"requestId":"(scripted-[a-z-]+)-\d+"/g, '"requestId":"$1-<n>"')
      // doctor's server says which process answered: "server" over MCP, "cli" from the shell.
      .replace(/"from":"(?:cli|server)","startedAt"/g, '"from":"<process>","startedAt"'),
  );
}

/** The scripted provider every tool and command call shares: images pass QA, plans compile. */
async function writeScript(dir: string): Promise<string> {
  const path = join(dir, "provider.mjs");
  const checks = ["background", "frame-count", "identity", "perspective", "style"];
  await writeFile(
    path,
    `import { pathToFileURL } from "node:url";
const { drawSubject } = await import(pathToFileURL(${JSON.stringify(synthetic)}));
const { decodeImage, encodePng } = await import(pathToFileURL(${JSON.stringify(raster)}));
export default {
  image(request) {
    // A request-change edit answers with the current version, keeping its size and transparency.
    if (request.references?.[0] && request.prompt.includes("Reference image 1 is the current version"))
      return { images: [{ mediaType: "image/png", bytes: encodePng(decodeImage(request.references[0].bytes)) }] };
    const m = /frame (\\d+) of/.exec(request.prompt);
    return { images: [{ mediaType: "image/png", bytes: encodePng(drawSubject(96, m?.[1] ? Number(m[1]) : 0)) }] };
  },
  decide() { return { answer: { type: "boolean", probability: 0 }, costUsd: 0.001 }; },
  vision() {
    return { text: JSON.stringify({
      prompt: "A friendly round icon, flat cel shading, bold outlines.",
      negativePrompt: "No text or photographic textures.",
      findings: [], violations: [], clamps: [], styleScore: 1, passed: true, reason: "scripted match",
      contents: { missing: [], forbidden: [], copied: [], differences: [] },
      checks: ${JSON.stringify(checks)}.map((check) => ({ check, passed: true, reason: "ok" })),
    }) };
  },
};`,
  );
  approve(path);
  return path;
}

let work: string;
let script: string;
let server: Client;

const settingsText = () => readFileSync(settingsPath, "utf8");

before(async () => {
  work = await tempDir("assetgrove-mcp-");
  script = await writeScript(work);
  server = await connect({ providerScript: script });
});

test("tools/list names equal the registry's tool names and no tool takes a CLI-only argument", async () => {
  const { tools } = await server.listTools();
  const expected = commands.flatMap((c) => (c.tool === null ? [] : [c.tool]));
  assert.deepEqual(tools.map((t) => t.name).sort(), [...expected].sort());
  assert.ok(!expected.includes("mcp"));
  for (const tool of tools) {
    const properties = Object.keys(tool.inputSchema.properties ?? {});
    for (const forbidden of ["providerScript", "json", "help", "dryRun", "routes", "autoApprove"])
      assert.ok(!properties.includes(forbidden), `${tool.name} takes ${forbidden}`);
    assert.ok(tool.outputSchema, `${tool.name} has an output schema`);
    const command = spec(tool.name);
    assert.equal(
      tool.annotations?.readOnlyHint,
      command.effect.readOnly && (command.effect.writesWith ?? []).length === 0,
      tool.name,
    );
    assert.equal(tool.annotations?.openWorldHint, command.effect.spends !== "never", tool.name);
    assert.equal(
      tool.annotations?.destructiveHint,
      ["pick", "pick_batch", "write_families"].includes(tool.name),
      tool.name,
    );
  }
  const version = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as Doc;
  assert.deepEqual(server.getServerVersion(), {
    name: version["name"],
    version: version["version"],
  });
});

/** The card the pick row wrote into the work directory's target. */
async function pickedCard(): Promise<string> {
  const target = join(work, "target");
  for (const entry of await readdir(target, { recursive: true })) {
    const path = join(target, entry.toString());
    if (!path.endsWith(".md") || /(^|[\\/])(index|log)\.md$/.test(path)) continue;
    if ((await readFile(path, "utf8")).includes("type: Game Asset")) return path;
  }
  throw new Error("the pick row wrote no card");
}

/** One call that answered running and then ended, kept under the shared state directory. */
let kept: Promise<Args> | undefined;
const keptTask = () =>
  (kept ??= answeredRunning().then(
    async ({ client, taskId }) => (await client.close(), { id: taskId }),
  ));

/**
 * One row per tool: `prepare` builds what the call needs in the work directory and returns its
 * arguments, reaching the command's own result fields. `script` names the scripted provider when
 * the shared one cannot answer the command; the CLI run and the tool call use the same one.
 * `prepare` sees the previous row's tool result, for a row that takes what that call made.
 */
interface Row {
  tool: string;
  prepare: (previous: Doc) => Promise<Args>;
  script?: () => Promise<string>;
  exitCode?: number;
  /** The command line's arguments, when they are not the tool's. */
  cli?: (args: Args) => Args;
}

const paths = {
  repo: () => join(work, "repo"),
  bible: () => join(work, "repo", ".assetgrove", "art-direction", "BIBLE.md"),
  world: () => join(work, "world"),
};

async function world() {
  const w = await syntheticWorld();
  await cp(w.dir, paths.world(), { recursive: true });
  await rm(w.dir, { recursive: true, force: true });
  const dir = paths.world();
  await writeFile(join(dir, "spec.json"), JSON.stringify(shelterSpec));
  await writeStyleBible(join(dir, "bible", "BIBLE.md"), w.bible);
  await writeFile(join(dir, "profile.json"), JSON.stringify(w.profile));
}

/** The fixture library (test/fixtures/library.ts) in the work directory, built once. */
async function library(): Promise<string> {
  const dir = join(work, "library");
  if (existsSync(dir)) return dir;
  const built = fixtureLibrary();
  await cp(built.dir, dir, { recursive: true });
  await rm(built.dir, { recursive: true, force: true });
  return dir;
}

/** A scripted provider module written into the work directory under `name`. */
async function moduleScript(name: string, body: string): Promise<string> {
  const path = join(work, name);
  await writeFile(path, body);
  approve(path);
  return path;
}

/** The provenance a hand-made model carries into `rig` and `lod`. */
const modelProvenance = {
  generator: "character-3d",
  route: "scripted:model3d:synthetic",
  models: ["synthetic"],
  prompt: "a synthetic quadruped",
  parameters: { gait: "quadruped", rigType: "quadruped", heightM: 0.45 },
  requestIds: ["req-1"],
  referenceHashes: [],
  bibleVersion: "2026-11-10",
  license: "MIT",
  providerTerms: ["synthetic"],
  startedAt: "2026-11-10T00:00:00.000Z",
  finishedAt: "2026-11-10T00:00:01.000Z",
  costUsd: 0,
  calls: [],
  digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
};

/** A quadruped target with a rig template and a groom: the `rig` and `look_dev` world. */
async function quadrupedWorld() {
  const dir = join(work, "quadruped");
  await mkdir(join(dir, "refs"), { recursive: true });
  const roles = ["turnaround-front", "turnaround-side", "turnaround-back"];
  for (const [i, role] of roles.entries())
    await writeFile(join(dir, "refs", `${role}.png`), encodePng(drawSubject(64, i * 4)));
  await mkdir(join(dir, "rig"));
  await writeFile(join(dir, "rig", "quadruped.json"), JSON.stringify(quadrupedTemplate()));
  const files = {
    dir,
    spec: join(dir, "spec.json"),
    bible: join(dir, "BIBLE.md"),
    profile: join(dir, "profile.json"),
    model: join(dir, "model.glb"),
    provenance: join(dir, "provenance.json"),
  };
  await writeFile(
    files.spec,
    JSON.stringify({
      kind: "character-3d",
      assetId: "kit",
      subject: "kit",
      gait: "quadruped",
      clips: ["walk"],
      heightM: 0.45,
    }),
  );
  await writeStyleBible(files.bible, {
    referenceLicense: "NOASSERTION",
    version: "2026-11-10",
    palette: PALETTE,
    references: roles.map((role) => ({
      path: `refs/${role}.png`,
      role,
      subject: "kit",
      view: { "turnaround-front": "front", "turnaround-side": "left", "turnaround-back": "back" }[
        role
      ],
    })),
    perspective: "refs/turnaround-front.png",
    subjects: { kit: { description: "a small synthetic quadruped" } },
  });
  await writeFile(
    files.profile,
    JSON.stringify({
      format: "assetgrove-target-profile/2",
      name: "synthetic-grove-quadruped",
      license: "MIT",
      frames: { width: 32, height: 32 },
      model3d: {
        format: "glb",
        budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
        units: "m",
        turntable: { sizePx: 64 },
        rig: { template: "rig/quadruped.json", kind: "synthetic-quadruped" },
        gaits: { walk: walkGait() },
        groom: {
          sizePx: 256,
          seasons: ["summer"],
          traits: { summer: "short, sleek, grey-brown" },
        },
      },
      layout: {
        media: "characters/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
        manifest: "characters/{{spec.assetId}}/manifest.json",
      },
      manifest: {
        assetId: "{{spec.assetId}}",
        source: { path: "{{output.path}}", mediaType: "{{output.mediaType}}" },
        license: "{{profile.license}}",
        review: { status: "pending" },
        contentHash: "{{output.sha256}}",
      },
      review: { path: "review.status", pending: "pending" },
    }),
  );
  await writeFile(files.model, syntheticQuadruped({ atlasUvs: true }));
  await writeFile(files.provenance, JSON.stringify(modelProvenance));
  return files;
}

/** A model the profile declares three detail levels for, as test/lod.test.ts builds it. */
async function lodWorld(): Promise<Args> {
  const dir = join(work, "lod");
  await mkdir(dir, { recursive: true });
  const profile = syntheticProfile({
    layout: {
      media: "assets/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
      manifest: "assets/{{spec.assetId}}/manifest.json",
    },
    manifest: {
      assetId: "{{spec.assetId}}",
      output: { path: "{{output.path}}", lods: "{{output.lods}}" },
      review: { status: "pending" },
    },
    model3d: {
      format: "glb",
      units: "m",
      budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 3 },
      turntable: { sizePx: 64 },
      lods: [
        { level: 0, triangleRatio: 1, minScreenHeight: 0.15 },
        { level: 1, triangleRatio: 0.33, minScreenHeight: 0.05 },
        { level: 2, triangleRatio: 0.1, minScreenHeight: 0 },
      ],
    },
  } as Partial<TargetProfile>);
  delete profile.validator;
  const files = {
    model: join(dir, "model.glb"),
    provenance: join(dir, "provenance.json"),
    spec: join(dir, "spec.json"),
    profile: join(dir, "profile.json"),
  };
  await writeFile(files.model, lodModel());
  await writeFile(
    files.provenance,
    JSON.stringify({ ...modelProvenance, generator: "model3d", parameters: {} }),
  );
  await writeFile(
    files.spec,
    JSON.stringify({
      kind: "character-3d",
      assetId: "kit",
      fields: {
        semantic: { role: "actor", entity: "grove.kit", archetype: null },
        accessibilityLabel: "A small synthetic kit",
      },
    }),
  );
  await writeFile(files.profile, JSON.stringify(profile));
  return { ...files, runs: join(dir, "runs") };
}

/** A bible with one approved identity record and its turnaround, as test/identity-cli.test.ts has. */
async function identityWorld(): Promise<{ dir: string; bible: string }> {
  const dir = join(work, "identity");
  const art = join(dir, "art");
  await mkdir(art, { recursive: true });
  const ref = createRaster(24, 24);
  setPixel(ref, 3, 3, [180, 90, 40, 255]);
  await writeFile(join(art, "bram-turnaround.png"), encodePng(ref));
  const data = structuredClone(BIBLE_PRESETS["cozy-storybook"]!);
  data.referenceLicense = "NOASSERTION";
  data.world = "Synthetic";
  data.identities = {
    bram: {
      version: "bram-3",
      approved: true,
      turnaround: "bram-turnaround.png",
      signatureFeatures: ["striped tail"],
      proportions: "round body",
      palette: ["#b45a28"],
    },
  };
  const bible = join(art, "BIBLE.md");
  await writeFile(bible, serializeBible(data, "# Synthetic\n\n## Do's and Don'ts\nDo.\n"));
  await writeFile(join(dir, "sheet.png"), syntheticSheet().png);
  return { dir, bible };
}

/**
 * An identity provider whose every answer is the same, so a long-lived server answers as a fresh
 * CLI. A decision's request ID names its candidate image, not the call's place in the order the
 * concurrently scored cases happen to call in.
 */
const identityScript = () =>
  moduleScript(
    "identity-provider.mjs",
    `import { createHash } from "node:crypto";
export default {
  image() { throw new Error("no image generation"); },
  vision() { return { text: '{"consistent": true, "conflicts": []}', costUsd: 0.0001 }; },
  decide(request) {
    const candidate = createHash("sha256").update(request.images[0].bytes).digest("hex");
    return { requestId: "identity-" + candidate.slice(0, 16), answer: { type: "score", score: 4 }, confidence: 0.62, costUsd: 0.00003 };
  },
};`,
  );

/** An eight-frame walk strip, its profile and the provenance fix-frame extends. */
async function stripWorld() {
  const dir = join(work, "strip");
  await mkdir(dir, { recursive: true });
  const { strip } = syntheticStrip({ count: 8, style: "painterly", motion: "walk", floatFrame: 3 });
  const files = { dir, strip: join(dir, "walk-right.png"), profile: join(dir, "profile.json") };
  await writeFile(files.strip, encodePng(strip));
  await writeFile(
    files.profile,
    JSON.stringify({ ...syntheticProfile(), frames: { width: 64, height: 64, durationMs: 100 } }),
  );
  await writeFile(
    `${files.strip}.provenance.json`,
    JSON.stringify({
      ...modelProvenance,
      generator: "sheet-import",
      route: "import:hand",
      models: ["hand"],
      prompt: "imported",
      parameters: {},
      requestIds: [],
      providerTerms: [],
    }),
  );
  return files;
}

/** The stage row's arguments: the still of the row world. */
const stageArgs = () => ({
  spec: join(paths.world(), "spec.json"),
  bible: join(paths.world(), "bible", "BIBLE.md"),
  profile: join(paths.world(), "profile.json"),
  runs: join(paths.world(), "runs"),
  candidates: 1,
});

const rows: Row[] = [
  { tool: "ops", prepare: async () => ({}) },
  {
    tool: "init",
    prepare: async () => ({
      directory: gitTarget(paths.repo()),
      profilePreset: "sprite-32",
      stylePreset: "flat-cartoon-kids",
      world: "Synthetic Grove",
    }),
  },
  { tool: "bible_check", prepare: async () => ({ bible: paths.bible() }) },
  { tool: "bible", prepare: async () => ({ action: "describe", bible: paths.bible() }) },
  {
    tool: "bible",
    prepare: async () => ({
      action: "preset",
      bible: paths.bible(),
      preset: "cozy-storybook",
      preview: true,
    }),
  },
  {
    tool: "plan",
    prepare: async () => {
      const dir = paths.repo();
      await writeFile(
        join(dir, "spec.json"),
        JSON.stringify({
          kind: "still",
          assetId: "icon",
          subject: "icon",
          animationFamily: "still",
        }),
      );
      await writeFile(join(dir, "profile.json"), JSON.stringify(syntheticProfile()));
      await writeFile(
        join(dir, "run-options.json"),
        JSON.stringify({ candidates: 1, strictness: 0.5 }),
      );
      return {
        spec: join(dir, "spec.json"),
        bible: paths.bible(),
        profile: join(dir, "profile.json"),
        runOptions: join(dir, "run-options.json"),
        out: join(dir, "plan.json"),
      };
    },
  },
  {
    tool: "apply",
    prepare: async () => {
      const plan = join(paths.repo(), "plan.json");
      return { plan, out: join(paths.repo(), "runs") };
    },
  },
  {
    tool: "stage",
    prepare: async () => {
      await world();
      return stageArgs();
    },
  },
  { tool: "estimate", prepare: async () => ({ command: "stage", args: stageArgs() }) },
  {
    tool: "lineup",
    prepare: async () => {
      const input = join(work, "lineup-input.png");
      await writeFile(input, encodePng(createRaster(8, 8)));
      return { input: [input], out: join(work, "lineup") };
    },
  },
  // The CLI reads the list from a file. A run over its cap refuses the list on both sides, so
  // neither leaves a record the other would find.
  {
    tool: "spend_batch",
    prepare: async () => {
      const runs = [{ command: "stage", args: { ...stageArgs(), cap: 0.0001 } }];
      await writeFile(join(work, "runs.json"), JSON.stringify(runs));
      return { runs };
    },
    cli: () => ({ file: join(work, "runs.json") }),
    exitCode: 3,
  },
  {
    tool: "pick",
    prepare: async () => {
      const runs = join(paths.world(), "runs");
      const [run] = await readdir(runs);
      const target = gitTarget(join(work, "target"));
      approveProfile(syntheticProfile(), { targetDir: target });
      return { run: join(runs, run!), candidate: "c1", target };
    },
  },
  // The CLI reads the batch from a file; the tool takes the same entries.
  {
    tool: "pick_batch",
    prepare: async () => {
      const runs = join(paths.world(), "runs");
      const [run] = await readdir(runs);
      const target = gitTarget(join(work, "batch-target"));
      approveProfile(syntheticProfile(), { targetDir: target });
      const entries = [{ run: join(runs, run!), candidate: "c1", target }];
      await writeFile(join(work, "batch.json"), JSON.stringify(entries));
      return { entries };
    },
    cli: () => ({ file: join(work, "batch.json") }),
  },
  // The edit needs a locked master from the same model. Pick parity has its own rows.
  {
    tool: "edit_track",
    script: async () => AUDIO_SCRIPT,
    prepare: async () => {
      writeSettings({ roles: { audio: { provider: "scripted", model: "google/lyria-4" } } });
      const p = await audioProject();
      const bytes = toneWav({ channels: 2, length: 45 * 44100 });
      const assets = join(p.target, "assets");
      await mkdir(assets, { recursive: true });
      await writeFile(join(assets, "theme.wav"), bytes);
      const card = newCard(
        { title: "Theme" },
        {
          type: "Game Asset",
          format: "assetgrove-card/1",
          resource: "theme.wav",
          kind: "music",
          generated: {
            by: "assetgrove/0.2.0 via scripted:audio:google/lyria-4",
            at: "2026-01-01T00:00:00Z",
          },
          lock: { sha256: sha256Hex(bytes) },
        },
      );
      await writeFile(join(assets, "theme.md"), writeCard(card));
      return {
        track: join(p.target, "assets", "theme.wav"),
        swapStem: "drums",
        with: "congas",
        bible: p.bible,
        profile: p.profilePath,
        runs: p.runs,
      };
    },
  },
  {
    tool: "spec_edit",
    prepare: async () => ({
      spec: join(paths.world(), "spec.json"),
      field: "subject",
      value: '"x"',
      preview: true,
    }),
  },
  {
    tool: "intake",
    prepare: async () => ({
      file: join(work, "target", "assets/source/fern/shelter.png"),
      target: join(work, "target"),
      profile: join(paths.world(), "profile.json"),
    }),
  },
  { tool: "review", prepare: async () => ({ address: await pickedCard(), comment: "a row" }) },
  { tool: "approve", prepare: async () => ({ address: await pickedCard() }), exitCode: 8 },
  { tool: "card_edit", prepare: async () => ({ address: await pickedCard(), title: "A row" }) },
  {
    tool: "card_describe",
    prepare: async () => ({ address: await pickedCard() }),
  },
  {
    tool: "card_accept",
    prepare: async () => {
      const describeScript = fileURLToPath(
        new URL("../fixtures/describe-script.ts", import.meta.url),
      );
      approve(describeScript);
      const result = await cli([
        "card",
        "describe",
        await pickedCard(),
        "--propose",
        "--provider-script",
        describeScript,
        "--runs",
        join(work, "suggestion-runs"),
        "--json",
      ]);
      assert.equal(result.code, 0, result.stdout + result.stderr);
      const proposed = JSON.parse(result.stdout) as Doc;
      const path = (proposed["proposals"] as { proposal: string }[])[0]!.proposal;
      const proposal = readProposal(path);
      const request = acceptRequest(
        path,
        proposal,
        ["description"],
        await loadAsset(locateAsset(proposal.card)),
      );
      await requireConfirmation(
        request,
        { settings: loadSettings(), prompt: { method: "tty", confirm: async () => true } },
        { person: true },
      );
      return {
        proposal: path,
        field: ["description"],
      };
    },
  },
  {
    tool: "request_change",
    prepare: async () => ({
      address: await pickedCard(),
      region: ["0,0,8,8 : a row"],
      candidates: 1,
      runs: join(paths.world(), "runs"),
    }),
  },
  {
    tool: "compare",
    prepare: async () => {
      const dir = join(work, "compare");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "before.png"), encodePng(drawSubject(48)));
      await writeFile(join(dir, "after.png"), encodePng(drawSubject(48, 2)));
      return {
        before: join(dir, "before.png"),
        candidate: join(dir, "after.png"),
        region: ["0,0,24,24 : check"],
        out: join(dir, "out"),
      };
    },
  },
  {
    tool: "look_segment",
    prepare: async () => {
      const dir = join(work, "segment");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "ref.png"), encodePng(drawSubject(48)));
      return { image: join(dir, "ref.png"), exclude: ["0,0,4,4"], out: join(dir, "m.png") };
    },
  },
  {
    tool: "look_sample",
    prepare: async () => {
      const dir = join(work, "sample");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "ref.png"), encodePng(drawSubject(48)));
      return { image: join(dir, "ref.png"), exclude: ["0,0,4,4"], swatches: join(dir, "s.png") };
    },
  },
  {
    tool: "vary",
    prepare: async () => {
      // Variations edit a still, so this row stages one beside the world's sprite-strip run.
      const dir = paths.world();
      const stills = join(dir, "still-runs");
      await writeFile(
        join(dir, "still.json"),
        JSON.stringify({
          kind: "still",
          assetId: "fern",
          animationFamily: "idle",
          fields: { description: "a fern" },
        }),
      );
      const staged = await cli([
        ...["stage", "--spec", join(dir, "still.json")],
        ...["--bible", join(dir, "bible", "BIBLE.md"), "--profile", join(dir, "profile.json")],
        ...["--runs", stills, "--candidates", "1", "--provider-script", script, "--json"],
      ]);
      assert.equal(staged.code, 0, staged.stderr + staged.stdout);
      return {
        run: (JSON.parse(staged.stdout) as Doc)["runDir"] as string,
        candidate: "c1",
        count: 2,
        runs: join(paths.world(), "vary-runs"),
      };
    },
  },
  { tool: "runs_list", prepare: async () => ({ runs: join(paths.world(), "runs") }) },
  {
    tool: "runs_show",
    prepare: async () => {
      const runs = join(paths.world(), "runs");
      const [run] = await readdir(runs);
      return { run: run!, runs };
    },
  },
  ...["runs_push", "runs_fetch", "runs_remove"].map((tool) => ({
    tool,
    prepare: async () => {
      const runs = join(paths.world(), "runs");
      const [run] = await readdir(runs);
      writeSettings({
        storage: {
          runs: { use: "archive" },
          stores: {
            archive: { uri: pathToFileURL(join(work, "archive")).href, auth: { kind: "local" } },
          },
        },
      });
      if (tool === "runs_remove") return { run: run! };
      return { run: run!, runs: tool === "runs_push" ? runs : join(work, "restored") };
    },
  })),
  { tool: "runs_status", prepare: keptTask },
  { tool: "runs_result", prepare: keptTask },
  {
    tool: "puppet",
    script: async () => {
      const path = fileURLToPath(new URL("../fixtures/painted-script.ts", import.meta.url));
      approve(path);
      return path;
    },
    prepare: async () => {
      const w = await syntheticWorld();
      await writeFile(join(w.bibleDir, "refs/fern-sheet.png"), drawing());
      await syntheticBibleMd(w, (b) => {
        b.identities["fern"] = {
          approved: true,
          version: "1",
          turnaround: "refs/fern-turnaround.png",
          references: ["refs/fern-sheet.png"],
          signatureFeatures: ["scarf"],
          proportions: "two heads tall",
          palette: ["#c86432"],
        };
        b.anchors.positive.find((a) => a.path === "refs/fern-sheet.png")!.view = "left";
      });
      await writeFile(join(w.dir, "profile.json"), JSON.stringify(w.profile));
      const dir = join(work, "puppet");
      await cp(w.dir, dir, { recursive: true });
      await rm(w.dir, { recursive: true, force: true });
      const bible = join(dir, relative(w.dir, w.bibleDir), "BIBLE.md");
      return { subject: "fern", bible, profile: join(dir, "profile.json"), cycles: "walk,wave" };
    },
  },
  {
    tool: "puppet_edit",
    prepare: async (previous) => ({ run: previous["runDir"], path: "parts.0.rest", value: "45" }),
  },
  {
    tool: "layer_scene",
    script: () =>
      moduleScript(
        "scene-provider.mjs",
        `
      export default {
        image: () => { throw Error("proposal must stop before edits") },
        vision: () => ({text:JSON.stringify({things:[
          {name:"lamp", x:10,y:40,width:80,height:200,grounded:true}
        ]}),costUsd:0.01})
      }`,
      ),
    prepare: async () => {
      const target = await library();
      const source = join(target, "assets", "big.png");
      const asset = await loadAsset(locateAsset(source));
      await writeFile(
        asset.reviewPath,
        writeReview(
          appendAnnotation(asset.record, {
            type: "Annotation",
            motivation: "assessing",
            "ag:action": "approve",
            created: "2026-12-31T00:00:00Z",
            target: { source: "big.png", "ag:version": asset.record.versions.at(-1)!.sha256 },
          }),
        ),
      );
      return { target, source, profile: join(target, ".assetgrove", "profile.json") };
    },
  },
  { tool: "status", prepare: async () => ({ target: await library() }) },
  {
    tool: "ls",
    prepare: async () => ({ address: `asset://${GAME}/by-tag/prop/`, target: await library() }),
  },
  {
    tool: "cat",
    prepare: async () => ({ address: `asset://${GAME}/lantern/image`, target: await library() }),
  },
  {
    tool: "audit",
    script: () =>
      moduleScript(
        "audit-provider.mjs",
        `export default {
  image() { throw new Error("no image generation"); },
  vision() { return { text: '{"styleScore": 0.8, "reason": "same look"}', costUsd: 0.0001 }; },
  decide() { return { answer: { type: "boolean", probability: 0 }, costUsd: 0.00001 }; },
};`,
      ),
    prepare: async () => ({
      set: `asset://${GAME}/by-tag/prop/`,
      target: await library(),
      bible: (await identityWorld()).bible,
      checks: ["style"],
    }),
  },
  {
    tool: "op",
    prepare: async () => {
      const input = join(work, "in.png");
      await writeFile(input, encodePng(drawSubject(48)));
      return { operation: "matte", inputs: [input], out: join(work, "out.png") };
    },
  },
  {
    tool: "stage_source",
    prepare: async () => {
      const dir = join(work, "aseprite");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "fern.aseprite"), fernAseprite());
      await writeFile(
        join(dir, "spec.json"),
        JSON.stringify({ kind: "sprite-strip", assetId: "fern", animationFamily: "idle" }),
      );
      await writeFile(
        join(dir, "profile.json"),
        JSON.stringify(syntheticProfile({ frames: { width: 32, height: 40, maxEdge: 256 } })),
      );
      return {
        source: join(dir, "fern.aseprite"),
        spec: join(dir, "spec.json"),
        profile: join(dir, "profile.json"),
        runs: join(dir, "runs"),
        digitalSourceType: "digitalCreation",
      };
    },
  },
  {
    tool: "render_sprite",
    prepare: async () => {
      const dir = join(work, "render");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "box.glb"), syntheticCharacter({ extents: [2, 3, 1] }));
      await writeFile(join(dir, "spec.json"), JSON.stringify({ kind: "still", assetId: "box" }));
      const camera = { projection: "parallel", yawDeg: 0, elevationDeg: 0, pixelsPerUnit: 10 };
      await writeFile(
        join(dir, "profile.json"),
        JSON.stringify({
          ...syntheticProfile({ frames: { width: 32, height: 40, maxEdge: 256 } }),
          camera,
        }),
      );
      return {
        model: join(dir, "box.glb"),
        spec: join(dir, "spec.json"),
        profile: join(dir, "profile.json"),
        runs: join(dir, "runs"),
        digitalSourceType: "digitalCreation",
      };
    },
  },
  {
    tool: "import",
    prepare: async () => {
      const dir = join(work, "sheet");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "sheet.png"), syntheticSheet().png);
      // The style test/sheet-cli.test.ts imports under, which the target validator accepts.
      const base = syntheticProfile();
      const profile = {
        ...base,
        style: { alpha: { mode: "soft" }, color: { rule: "full" } },
        manifest: { ...(base.manifest as Doc), style: "{{profile.style?}}" },
      };
      await writeFile(join(dir, "profile.json"), JSON.stringify(profile));
      return {
        sheet: join(dir, "sheet.png"),
        profile: join(dir, "profile.json"),
        asset: "fern",
        tool: "hand drawn",
        noPropose: true,
        digitalSourceType: "digitalCreation",
        imports: join(dir, "imports"),
      };
    },
  },
  {
    tool: "write_families",
    prepare: async () => {
      const dir = join(work, "sheet");
      const imported = join(dir, "imports", (await readdir(join(dir, "imports")))[0]!);
      const proposal = JSON.parse(await readFile(join(imported, "grouping.json"), "utf8")) as Doc;
      const grouping = join(dir, "confirmed.json");
      await writeFile(
        grouping,
        JSON.stringify({
          ...proposal,
          status: "confirmed",
          families: [
            { name: "walk-right", frames: [5, 6, 7, 8, 9, 10], reason: "legs swing, facing right" },
            { name: "walk-left", mirrorOf: "walk-right", reason: "mirror of walk-right" },
          ],
        }),
      );
      const target = join(dir, "target");
      await mkdir(target, { recursive: true });
      approveProfile(syntheticProfile(), { targetDir: target });
      return { import: imported, target, grouping };
    },
  },
  {
    tool: "generate_sheet",
    // The model draws the 16-figure sheet the spec asks for; the grouping call proposes nothing.
    script: () =>
      moduleScript(
        "sheet-provider.mjs",
        `const png = ${JSON.stringify(Buffer.from(syntheticSheet().png).toString("base64"))};
export default {
  image: () => ({ images: [{ mediaType: "image/png", bytes: Uint8Array.from(Buffer.from(png, "base64")) }], costUsd: 0.2 }),
  vision: () => ({ text: JSON.stringify({ families: [], unassigned: [] }), costUsd: 0.01 }),
};`,
      ),
    prepare: async () => {
      const dir = paths.world();
      await writeFile(
        join(dir, "sheet-spec.json"),
        JSON.stringify({ ...shelterSpec, frames: { count: 16 } }),
      );
      return {
        spec: join(dir, "sheet-spec.json"),
        bible: join(dir, "bible", "BIBLE.md"),
        profile: join(dir, "profile.json"),
        imports: join(dir, "imports"),
      };
    },
  },
  {
    tool: "generate_pieces",
    // One 2x2 sheet with a figure per cell, each recognised as the piece asked for there.
    script: () => {
      const sheet = createRaster(128, 128);
      sheet.data.fill(255);
      for (let i = 0; i < 4; i++)
        for (let y = 0; y < 24; y++)
          for (let x = 0; x < 16; x++)
            setPixel(sheet, (i % 2) * 64 + 16 + x, (i >> 1) * 64 + 50 - y, [40, 80, 120, 255]);
      return moduleScript(
        "pieces-provider.mjs",
        `const png = ${JSON.stringify(Buffer.from(encodePng(sheet)).toString("base64"))};
export default {
  image: () => ({ images: [{ mediaType: "image/png", bytes: Uint8Array.from(Buffer.from(png, "base64")) }], costUsd: 0.2 }),
  vision: () => ({ text: "[1,2,3,4]", costUsd: 0.01 }),
};`,
      );
    },
    prepare: async () => {
      const dir = paths.world();
      await writeFile(
        join(dir, "pieces-profile.json"),
        JSON.stringify(sampleProfile({ frames: { width: 32, height: 32 } })),
      );
      await writeFile(
        join(dir, "pieces.json"),
        JSON.stringify({
          subjects: [
            { name: "bean", states: ["young", "grown"] },
            { name: "soil", states: ["dry", "wet"] },
          ],
        }),
      );
      return {
        spec: join(dir, "pieces.json"),
        bible: join(dir, "bible", "BIBLE.md"),
        profile: join(dir, "pieces-profile.json"),
        target: join(dir, "pieces-target"),
      };
    },
  },
  {
    tool: "fill_facings",
    // An empty library of a four-facing profile: north, east and south are generated (the script
    // draws one six-figure strip each) and west is the mirror of the generated east.
    script: () =>
      moduleScript(
        "facings-provider.mjs",
        `const png = ${JSON.stringify(Buffer.from(syntheticSheet({ families: [{ name: "walk", count: 6, facing: 1, walk: false }] }).png).toString("base64"))};
export default {
  image: () => ({ images: [{ mediaType: "image/png", bytes: Uint8Array.from(Buffer.from(png, "base64")) }], costUsd: 0.2 }),
  vision: () => ({ text: JSON.stringify({ families: [{ name: "walk", frames: [1, 2, 3, 4, 5, 6] }] }), costUsd: 0.01 }),
};`,
      ),
    prepare: async () => {
      const dir = paths.world();
      const facingProfile = {
        ...syntheticProfile(),
        animation: { facings: { set: "four" } },
      } as TargetProfile;
      await writeFile(join(dir, "facings-profile.json"), JSON.stringify(facingProfile));
      const target = join(dir, "facings-target");
      await mkdir(target, { recursive: true });
      approveProfile(facingProfile, { targetDir: target });
      await writeFile(
        join(dir, "facings-spec.json"),
        JSON.stringify({ ...shelterSpec, action: "walk", template: "none", frames: { count: 6 } }),
      );
      return {
        target,
        spec: join(dir, "facings-spec.json"),
        bible: join(dir, "bible", "BIBLE.md"),
        profile: join(dir, "facings-profile.json"),
        imports: join(dir, "facings-imports"),
      };
    },
  },
  {
    tool: "turnaround",
    // One candidate: the script draws a clean 2 x 2 sheet for "Candidate 1 of".
    script: async () => TURNAROUND_SCRIPT,
    prepare: async () => {
      const dir = paths.world();
      const photo = join(work, "turnaround-photo.png");
      await writeFile(photo, encodePng(drawSubject(64)));
      return {
        subject: "fern",
        photo: [photo],
        bible: join(dir, "bible", "BIBLE.md"),
        profile: join(dir, "profile.json"),
        candidates: 1,
      };
    },
  },
  {
    tool: "rig",
    prepare: async () => {
      const w = await quadrupedWorld();
      return {
        model: w.model,
        provenance: w.provenance,
        spec: w.spec,
        profile: w.profile,
        runs: join(w.dir, "rigged"),
      };
    },
  },
  {
    tool: "look_dev",
    script: async () => LOOKDEV_SCRIPT,
    prepare: async (rigged) => {
      // The model the rig row's tool call made.
      const dir = join(work, "quadruped");
      const [candidate] = rigged["candidates"] as { file: string; provenance: unknown }[];
      const provenance = join(dir, "rigged.provenance.json");
      await writeFile(provenance, JSON.stringify(candidate!.provenance));
      return {
        model: join(rigged["runDir"] as string, candidate!.file),
        provenance,
        spec: join(dir, "spec.json"),
        bible: join(dir, "BIBLE.md"),
        profile: join(dir, "profile.json"),
        runs: await tempDir("assetgrove-look-dev-runs-"),
      };
    },
  },
  { tool: "lod", prepare: lodWorld },
  {
    tool: "materials",
    // Fake-only renderer: it copies the albedo; the lit checks come from the scripted vision.
    script: () =>
      moduleScript(
        "materials-provider.mjs",
        `export default { image() { throw new Error("unexpected model generation"); }, vision() { return { text: JSON.stringify({ checks: ["flat-albedo", "normal-orientation", "emissive-placement", "dusk-rain", "night"].map((check) => ({ check, passed: true, reason: "synthetic fixture" })) }) }; } };`,
      ),
    prepare: async () => {
      const dir = join(work, "materials");
      await mkdir(dir, { recursive: true });
      const renderer = join(dir, "render.mjs");
      await writeFile(
        renderer,
        "import { copyFileSync } from 'node:fs'; copyFileSync(process.argv[2], process.argv[3]);",
      );
      const raster = createRaster(8, 8);
      for (let y = 1; y < 7; y++)
        for (let x = 1; x < 7; x++) setPixel(raster, x, y, [100, 100, 100, 255]);
      const albedo = join(dir, "albedo.png");
      await writeFile(albedo, encodePng(raster));
      await writeFile(
        join(dir, "spec.json"),
        JSON.stringify({
          kind: "still",
          assetId: "synthetic",
          frames: { count: 1, width: 4, height: 4 },
        }),
      );
      await writeFile(
        join(dir, "profile.json"),
        JSON.stringify({
          format: "assetgrove-target-profile/2",
          name: "synthetic",
          license: "MIT",
          frames: { width: 4, height: 4 },
          style: {
            materials: {
              channels: ["height", "normal"],
              scales: [1, 2],
              flickerBound: 0,
              lightRig: {
                "dusk-rain": { direction: [0.5, -0.5, 1], intensity: 0.4 },
                night: { direction: [0, 0, 1], intensity: 0.1 },
              },
              preview: {
                version: "synthetic-copy-1",
                command: [process.execPath, renderer, albedo, "{{output}}"],
              },
            },
          },
        }),
      );
      approveProfile(JSON.parse(await readFile(join(dir, "profile.json"), "utf8")), {
        profileDir: dir,
      });
      await writeFile(
        join(dir, "derivation.json"),
        JSON.stringify({
          maps: {
            height: { method: "mask-extraction", version: "1", path: "albedo.png" },
            normal: { method: "height-derived-normal", version: "1" },
          },
        }),
      );
      return {
        albedo,
        spec: join(dir, "spec.json"),
        profile: join(dir, "profile.json"),
        derivation: join(dir, "derivation.json"),
        out: join(dir, "out"),
      };
    },
  },
  {
    tool: "identity_check",
    script: identityScript,
    prepare: async () => ({ bible: (await identityWorld()).bible }),
  },
  {
    tool: "identity_eval",
    script: identityScript,
    prepare: async () => {
      const { dir, bible } = await identityWorld();
      // Distinct images, so each case's decision carries its own request ID (identityScript).
      await writeFile(join(dir, "other.png"), encodePng(createRaster(24, 25)));
      const cases = [
        { image: "sheet.png", subject: "bram", same: true, qa: true },
        { image: "other.png", subject: "bram", same: true, qa: false },
      ];
      await writeFile(join(dir, "cases.json"), JSON.stringify(cases));
      return { bible, cases: join(dir, "cases.json"), log: join(dir, "eval.jsonl") };
    },
  },
  {
    tool: "animation_qa",
    prepare: async () => {
      const w = await stripWorld();
      return {
        strip: w.strip,
        family: "walk",
        profile: w.profile,
        out: join(w.dir, "qa"),
        noVision: true,
      };
    },
    // Frame 3 floats above the ground line: QA names it, which is the command's own result.
    exitCode: 5,
  },
  {
    tool: "fix_frame",
    script: async () => ANIMATION_SCRIPT,
    prepare: async () => {
      const w = join(work, "strip");
      return {
        strip: join(w, "walk-right.png"),
        family: "walk",
        profile: join(w, "profile.json"),
        frame: 3,
        from: 2,
        out: join(w, "fixed"),
      };
    },
  },
  {
    tool: "recipe",
    prepare: async () => {
      const dir = join(work, "recipe");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "hero.png"), encodePng(drawSubject(48)));
      await writeFile(
        join(dir, "recipe.json"),
        JSON.stringify({
          format: "assetgrove-recipe/1",
          steps: [
            { op: "trim" },
            { op: "pad", params: { top: 2, right: 2, bottom: 2, left: 2 } },
            { op: "renditions", params: { scales: [1, 2] } },
          ],
        }),
      );
      return {
        recipe: join(dir, "recipe.json"),
        inputs: [join(dir, "hero.png")],
        out: join(dir, "out"),
      };
    },
  },
  {
    tool: "rendition",
    prepare: async () => {
      const recipes = join(work, "rendition-recipes");
      await mkdir(recipes, { recursive: true });
      const source = join(recipes, "source.png");
      const bytes = encodePng(drawSubject(48));
      await writeFile(source, bytes);
      await writeFile(
        join(recipes, "thumbnail.json"),
        JSON.stringify({
          format: "assetgrove-recipe/1",
          steps: [{ op: "flip" }],
        }),
      );
      return {
        recipes,
        recipe: "thumbnail",
        source,
        sourceSha256: sha256Hex(bytes),
        out: join(work, "renditions"),
        digitalSourceType: "digitalCreation",
        preview: true,
      };
    },
  },
  {
    tool: "deliver",
    prepare: async () => {
      const project = join(work, "delivery-project");
      const target = gitTarget(join(project, "target"));
      const assets = join(target, "assets");
      await mkdir(assets, { recursive: true });
      await writeFile(
        join(target, "index.md"),
        `---\nokf_version: 0.2\ntype: Asset Library\ngame: ${GAME}\n---\n\n# ${GAME}\n`,
      );
      await mkdir(join(project, "recipes"), { recursive: true });
      await writeFile(
        join(project, "recipes", "mirror.json"),
        JSON.stringify({ format: "assetgrove-recipe/1", steps: [{ op: "flip", params: {} }] }),
      );
      const bytes = embedDigitalSourceType(
        encodePng(drawSubject(16, 1)),
        "image/png",
        DIGITAL_SOURCE_TYPES.generated,
      );
      const sha256 = sha256Hex(bytes);
      await writeFile(
        join(assets, "lantern.review.json"),
        writeReview(
          appendVersion(emptyReview(`asset://${GAME}/lantern/review`), {
            sha256,
            at: "2026-01-01T00:00:00Z",
            run: "r-lantern",
            candidate: "c1",
            confirmation: { method: "tty" },
          }),
        ),
      );
      await writeFile(join(assets, "lantern.png"), bytes);
      await writeFile(
        join(assets, "lantern.md"),
        `---\ntype: Game Asset\nformat: assetgrove-card/1\ntitle: lantern\nresource: lantern.png\nversion: 1\nlock: { sha256: ${sha256} }\n---\n`,
      );
      const selection = join(project, "selection.json");
      await writeFile(
        selection,
        JSON.stringify({
          format: "assetgrove-delivery/1",
          recipes: "recipes",
          items: [
            {
              asset: "target/assets/lantern.md",
              version: 1,
              recipe: "mirror",
              to: "icons",
              name: "lantern",
            },
          ],
        }),
      );
      return { selection, out: join(work, "delivered"), preview: true };
    },
  },
  ...[
    "library_check",
    "library_rebuild",
    "library_stats",
    "library_worklist",
    "library_drift",
    "library_relations",
  ].map((tool) => ({
    tool,
    prepare: async (): Promise<Args> => {
      const profile = join(work, "library-profile.json");
      await writeFile(profile, JSON.stringify(syntheticProfile()));
      return { target: join(work, "target"), profile };
    },
  })),
  {
    tool: "library_diff",
    prepare: async () => {
      const target = bareGitTarget(join(work, "diff-target"));
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: target, encoding: "utf8" }).trim();
      git(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "commit",
        "--allow-empty",
        "-m",
        "base",
      );
      const base = git("rev-parse", "HEAD");
      await writeFile(
        join(target, "lamp.md"),
        "---\ntype: Game Asset\nformat: assetgrove-card/1\ntitle: Lamp\nresource: lamp.png\ntags: [prop]\n---\n",
      );
      git("add", "lamp.md");
      git(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "commit",
        "-m",
        "add lamp",
      );
      return { target, base, head: "HEAD" };
    },
  },
  {
    tool: "library_labels",
    prepare: async () => {
      const target = join(work, "target");
      const config = join(target, ".assetgrove");
      await mkdir(config, { recursive: true });
      await writeFile(join(config, "profile.json"), JSON.stringify(syntheticProfile()));
      await writeFile(
        join(config, "labels.json"),
        JSON.stringify({
          format: "assetgrove-labels/1",
          labels: [{ name: "prop", aliases: ["props"] }],
        }),
      );
      return { target };
    },
  },
  // The cards' own bible version: nothing is made under another one, so no call is made.
  {
    tool: "library_judge_stale",
    prepare: async (): Promise<Args> => {
      const profile = join(work, "library-profile.json");
      await writeFile(profile, JSON.stringify(syntheticProfile()));
      const bible = join(work, "judge-bible.json");
      await writeFile(bible, JSON.stringify({ version: "synthetic-1" }));
      return { target: join(work, "target"), profile, bible };
    },
  },
  // The picked asset's file, edited by hand, adopted with the handed-off version as the original.
  {
    tool: "library_adopt",
    prepare: async (): Promise<Args> => {
      const profile = join(work, "library-profile.json");
      await writeFile(profile, JSON.stringify(syntheticProfile()));
      const target = join(work, "target");
      // The run that made the asset, in the project's runs directory, where adopt reads it.
      const record = await readFile(join(target, "assets/source/fern/fern-shelter.review.json"));
      const run = /"run":"([^"]+)"/.exec(record.toString("utf8"))![1]!;
      await cp(join(paths.world(), "runs", run), join(target, ".assetgrove/runs", run), {
        recursive: true,
      });
      const media = join(target, "assets/source/fern/shelter.png");
      const original = join(work, "original.png");
      await cp(media, original);
      const edited = decodeImage(new Uint8Array(await readFile(media)));
      edited.data[3] = 255 - edited.data[3]!;
      await writeFile(media, encodePng(edited));
      return { target, profile, asset: "fern-shelter", original };
    },
    // Headless settings never adopt (design section 3.3): exit 8 and nothing written.
    exitCode: 8,
  },
  { tool: "settings", prepare: async () => ({ action: "path" }) },
  // Headless settings: the change exits 8 confirmation_required and writes nothing.
  { tool: "settings_change", prepare: async () => ({ runUsd: 4 }), exitCode: 8 },
  { tool: "extensions", prepare: async () => ({}) },
  {
    tool: "doctor",
    // The target has no Git LFS hooks set, which blocks only a push: doctor is ready, exit 0.
    exitCode: 0,
    prepare: async () => {
      const profile = join(work, "library-profile.json");
      await writeFile(profile, JSON.stringify(syntheticProfile()));
      return { profile, target: join(work, "target") };
    },
  },
  {
    tool: "atlas_check",
    // An empty target: its index is missing, a problem in both documents.
    exitCode: 6,
    prepare: async () => {
      const profile = join(work, "atlas-profile.json");
      await writeFile(
        profile,
        JSON.stringify(syntheticProfile({ handoff: [{ preset: "atlas-pack" }] })),
      );
      return { profile, target: join(work, "target") };
    },
  },
  ...[
    "storage_set",
    "storage_push",
    "storage_fetch",
    "storage_status",
    "storage_pin",
    "storage_unpin",
    "storage_evict",
  ].map((tool) => ({
    tool,
    prepare: async (): Promise<Args> => {
      const profile = join(work, "library-profile.json");
      await writeFile(profile, JSON.stringify(syntheticProfile()));
      const target = join(work, "target");
      if (tool === "storage_set") return { target, profile, asset: "fern-shelter", level: "local" };
      if (tool === "storage_pin" || tool === "storage_unpin") {
        return { target, profile, asset: "fern-shelter" };
      }
      // fern-shelter is local, which evict refuses; --cache needs no asset.
      if (tool === "storage_evict") {
        git(target, [
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@example.test",
          "commit",
          "--allow-empty",
          "-qm",
          "initial",
        ]);
        return { target, profile, cache: true };
      }
      return { target, profile };
    },
  })),
  {
    tool: "storage_share",
    prepare: async () => ({ list: true }),
  },
  ...["storage_whoami", "storage_prune"].map((tool) => ({
    tool,
    prepare: async () => {
      writeSettings({
        storage: {
          store: { use: "m" },
          stores: { m: { uri: pathToFileURL(join(work, "store")).href, auth: { kind: "local" } } },
        },
      });
      await mkdir(join(work, "store"), { recursive: true });
      return { target: join(work, "target") };
    },
  })),
  { tool: "spend", prepare: async () => ({ action: "status", workItem: "mcp-row" }) },
  { tool: "spend_reconcile", prepare: async () => ({}) },
  { tool: "disclosure", prepare: async () => ({ root: work }) },
];

// extensions_setup needs a pack with setup. Compare extensions_add, which reads a package registry, in test/release/extensions-add.test.ts.
const compared = new Set(
  commands
    .filter((c) => c.tool !== null && c.tool !== "extensions_setup" && c.tool !== "extensions_add")
    .map((c) => c.tool as string),
);
// One server per scripted provider; the shared one serves every row that names none.
const servers = new Map<string, Client>();
let previous: Doc = {};

async function compareRow(row: Row): Promise<void> {
  if (!servers.has(script)) servers.set(script, server);
  const provider = row.script ? await row.script() : script;
  const listed = settingsText();
  const args = await row.prepare(previous);
  // Refresh the server after a row changes headless approvals.
  if (!servers.has(provider) || settingsText() !== listed)
    servers.set(provider, await connect({ providerScript: provider }));
  // A paid row runs under the work directory, which is restored between the command and the
  // tool, so neither returns a finished run another test left in the default runs directory.
  const command = spec(row.tool);
  if (command.plan !== undefined && "runs" in command.input.properties && !("runs" in args))
    args["runs"] = join(work, ".runs");
  const label = `${row.tool} ${JSON.stringify(args)}`;
  // The command and the tool start from the same files: the work directory is restored between.
  const snapshot = `${work}.snapshot`;
  await rm(snapshot, { recursive: true, force: true });
  cpSync(work, snapshot, { recursive: true });
  const ran = await cli(commandLine(spec(row.tool), row.cli?.(args) ?? args, provider));
  const document = JSON.parse(ran.stdout) as Doc;
  // A paid run's directory may sit outside the work directory (the default runs directory):
  // it goes too, or the tool would return the command's finished run (reused) instead.
  const removeRun = async (doc: Doc) => {
    const runDir = doc["runDir"];
    if (
      typeof runDir === "string" &&
      !runDir.startsWith(`${work}${sep}`) &&
      /[\\/]r-[0-9a-f]{16}$/.test(runDir)
    )
      await rm(runDir, { recursive: true, force: true });
  };
  await removeRun(document);
  await rm(work, { recursive: true, force: true });
  await rename(snapshot, work);
  const mcp = servers.get(provider)!;
  let result = await mcp.callTool({ name: row.tool, arguments: args });
  // A slow runner (Windows) can pass ANSWER_WITHIN_MS: the call then answers running, and what it
  // returned is collected through runs_result, which waits and answers running again until it ends.
  while ((result.structuredContent as Doc | undefined)?.["running"] === true) {
    const id = (result.structuredContent as Doc)["taskId"];
    result = await mcp.callTool({ name: "runs_result", arguments: { id } });
  }
  await removeRun(result.structuredContent as Doc);
  assert.equal(ran.code, row.exitCode ?? 0, `${label}: ${ran.stderr}`);
  // The document carries the command's own result fields, not only a refusal.
  const fields = Object.keys(document).filter(
    (k) => !["ok", "exitCode", "command", "error"].includes(k),
  );
  assert.ok(fields.length > 0, `${label}: no result fields`);
  assert.equal(result.isError, document["ok"] !== true, label);
  if (row.tool === "cat") {
    // cat carries the read once: the document lists each content's uri and mimeType, and the
    // contents follow as image content or embedded resources, in order.
    const contents = document["contents"] as Array<{ uri: string; mimeType: string }>;
    const listed = contents.map(({ uri, mimeType }) => ({ uri, mimeType }));
    assert.deepEqual(
      normalise(result.structuredContent),
      normalise({ ...document, contents: listed }),
      label,
    );
    const items = (result.content as Array<Doc>).slice(1);
    const carried = items.map((item, i) =>
      item["type"] === "image" ? { ...listed[i], blob: item["data"] } : item["resource"],
    );
    assert.deepEqual(carried, contents, label);
  } else if (row.tool === "doctor") {
    // doctor reports which process it ran in: the server over MCP, the CLI otherwise;
    // every other field is the same.
    const server = (result.structuredContent as { server: Doc }).server;
    assert.equal(server["from"], "server", label);
    assert.equal((document["server"] as Doc)["from"], "cli", label);
    assert.deepEqual(
      normalise({ ...(result.structuredContent as Doc), server: { ...server, from: "cli" } }),
      normalise(document),
      label,
    );
  } else {
    // A tool says how its confirmation form ended (`form`), which the CLI has none of: a call
    // that needed a person from a client that shows no form says `unavailable`.
    const { form, ...rest } = result.structuredContent as Doc;
    const asked = (document["error"] as Doc | undefined)?.["code"] === "confirmation_required";
    assert.equal(form, asked ? "unavailable" : undefined, label);
    assert.deepEqual(normalise(rest), normalise(document), label);
  }
  const [text] = result.content as { type: string; text: string }[];
  assert.deepEqual(JSON.parse(text!.text), result.structuredContent, label);
  previous = result.structuredContent as Doc;
}

// One test per tool, in row order (a row may build on the previous row's result), running each of
// the tool's rows; a registry tool with no row fails.
const byTool = new Map<string, Row[]>();
for (const row of rows) byTool.set(row.tool, [...(byTool.get(row.tool) ?? []), row]);
for (const [tool, toolRows] of byTool) {
  test(`${tool}: structuredContent deep-equals the CLI --json document`, async () => {
    assert.ok(compared.has(tool), `${tool} is not a tool the CLI-equality table compares`);
    for (const row of toolRows) await compareRow(row);
  });
}
for (const tool of compared)
  if (!byTool.has(tool))
    test(`${tool}: structuredContent deep-equals the CLI --json document`, () => {
      assert.fail(`${tool} has no row in the CLI-equality table`);
    });

async function settingsFile(settings: Doc): Promise<string> {
  const dir = await tempDir("assetgrove-mcp-settings-");
  const path = join(dir, "settings.json");
  await writeFile(path, JSON.stringify({ format: "assetgrove-settings/2", ...settings }));
  return path;
}

const MARK = "anthropic/requiresUserInteraction";

test("the requiresUserInteraction mark follows confirm, and headless settings lift it from spend, pick and write tools", async () => {
  const confirmKinds = commands.filter((c) => c.tool !== null && c.confirm !== undefined);
  assert.ok(confirmKinds.some((c) => c.confirm === "spend"));
  assert.ok(confirmKinds.some((c) => c.confirm === "pick"));
  assert.ok(confirmKinds.some((c) => c.confirm === "write"));

  assert.equal(spec("spec_edit").personOnly, true);
  assert.notEqual(spec("bible").personOnly, true);
  assert.equal(spec("bible").confirm, undefined);

  const attended = await connect({
    env: { ...process.env, ASSETGROVE_CONFIG: await settingsFile({}) },
  });
  for (const tool of (await attended.listTools()).tools) {
    const command = spec(tool.name);
    assert.equal(tool._meta?.[MARK] === true, command.confirm !== undefined, tool.name);
    if (tool.name === "bible") assert.equal(tool._meta?.[MARK], undefined);
    if (tool.name === "spec_edit") assert.equal(tool._meta?.[MARK], true);
  }

  const headless = await connect({
    env: {
      ...process.env,
      ASSETGROVE_CONFIG: await settingsFile({ headless: { operator: "ci:example" } }),
    },
  });
  for (const tool of (await headless.listTools()).tools) {
    const command = spec(tool.name);
    // A tool whose every call is person-only stays marked under headless settings.
    if (command.personOnly === true) assert.equal(tool._meta?.[MARK], true, tool.name);
    else if (
      command.confirm === "spend" ||
      command.confirm === "pick" ||
      command.confirm === "write"
    )
      assert.equal(tool._meta?.[MARK], undefined, tool.name);
    else assert.equal(tool._meta?.[MARK] === true, command.confirm !== undefined, tool.name);
    if (tool.name === "bible") assert.equal(tool._meta?.[MARK], undefined);
  }
});

test("turnaround's checkPhotos over MCP: estimate plans the photo check, and the tool reports coverage", async () => {
  const w = await syntheticWorld();
  const dir = realpathSync(w.dir);
  temporary.push(dir);
  const photos = [join(dir, "fern-1.png"), join(dir, "fern-2.png")];
  await writeFile(photos[0]!, encodePng(drawSubject(80, 3)));
  await writeFile(photos[1]!, encodePng(drawSubject(80, -3)));
  await writeFile(join(dir, "profile.json"), JSON.stringify(w.profile));
  const args = {
    subject: "fern",
    photo: photos,
    bible: await writeStyleBible(join(dir, "bible", "BIBLE.md"), w.bible),
    profile: join(dir, "profile.json"),
    runs: join(dir, "runs"),
    checkPhotos: true,
  };
  const client = await connect({ providerScript: PHOTO_VIEW_SCRIPT });

  // A tool has no --dry-run: `estimate` returns the command's dry-run document.
  const planned = await client.callTool({
    name: "estimate",
    arguments: { command: "turnaround", args },
  });
  assert.equal(planned.isError, false, JSON.stringify(planned.content));
  const plan = (planned.structuredContent as { plan: Doc }).plan;
  assert.equal(plan["kind"], "turnaround-photo-check");
  assert.equal((plan["photoCheck"] as Doc)["planned"], true);
  assert.equal(existsSync(args.runs), false);

  const ran = await client.callTool({ name: "turnaround", arguments: args });
  assert.equal(ran.isError, false, JSON.stringify(ran.content));
  const check = ran.structuredContent as Doc;
  assert.deepEqual(
    (check["coverage"] as Array<{ view: string; covered: boolean }>).map((c) => [
      c.view,
      c.covered,
    ]),
    [
      ["front", true],
      ["three-quarter", false],
      ["side", true],
      ["back", false],
    ],
  );
  assert.deepEqual(check["missing"], ["three-quarter", "back"]);
  assert.ok((check["spentUsd"] as number) > 0);
});
