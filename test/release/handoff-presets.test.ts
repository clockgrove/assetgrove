import { useSigning } from "../fixtures/signing.ts";
import "../fixtures/env.ts";
import { approve, approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { cli as callCli, type CliCallResult as Result } from "../../src/testing/cli.ts";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { failureOutcome } from "../../src/commands/result.ts";
import { PROFILE_PRESETS } from "../../src/init.ts";
import { pick, writeToTarget } from "../../src/handoff.ts";
import type { TargetWrite } from "../../src/handoff.ts";
import { PRESETS } from "../../src/handoff/presets/index.ts";
import { canCarryCredentials, readCredentials } from "../../src/credentials.ts";
import { markableMediaType } from "../../src/handoff/mark-check.ts";
import type { HandoffPreset, PresetRegistry } from "../../src/handoff/presets/index.ts";
import { decodeImage, encodePng } from "../../src/image/raster.ts";
import { writeRun } from "../../src/loop.ts";
import type { RunRecord, StagedCandidate } from "../../src/loop.ts";
import {
  DIGITAL_SOURCE_TYPES,
  embedDigitalSourceType,
  readDigitalSourceType,
  readMarkedModels,
} from "../../src/metadata.ts";
import { GLB_MEDIA_TYPE } from "../../src/model3d/glb.ts";
import { sha256 } from "../../src/request.ts";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { importSheet, writeFamilies } from "../../src/sheet/import.ts";
import type { Grouping } from "../../src/sheet/types.ts";
import type { Provenance, TargetProfile } from "../../src/types.ts";
import { git, gitTarget } from "../fixtures/git.ts";
import { syntheticCharacter } from "../fixtures/glb.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import {
  drawSubject,
  shelterSpec,
  syntheticProfile,
  syntheticWorld,
  writeStyleBible,
} from "../fixtures/synthetic.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const passingScript = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));
approve(passingScript);

const PNG = encodePng(drawSubject(32));
const SIDE = encodePng(drawSubject(8));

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

const RUN = { runId: "r1", candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" };

/** The example profile of docs/target-profile.md: provenance written beside the media. */
function docsProfile(): TargetProfile {
  const base = syntheticProfile();
  delete base.validator;
  return {
    ...base,
    manifest: {
      assetManifestVersion: 1,
      assetId: "{{spec.assetId}}",
      animationFamily: "{{spec.animationFamily}}",
      source: {
        kind: "generated",
        path: "{{output.path}}",
        creator: "{{profile.creator}}",
        tool: "assetgrove",
      },
      license: "{{profile.license}}",
      provenance: {
        prompt: "{{provenance.prompt}}",
        references: "{{provenance.referenceHashes}}",
      },
      review: { status: "pending" },
      semantic: "{{spec.fields.semantic?}}",
      frames: "{{output.frames}}",
      anchor: "{{output.anchor}}",
      bounds: "{{output.bounds}}",
      palette: "{{output.palette?}}",
      contentHash: "{{output.sha256}}",
    },
  };
}

/** The hand-offs whose bytes are pinned in `BASE`. */
function cases(): Record<string, () => Omit<TargetWrite, "targetDir">> {
  const strip = (profile: TargetProfile) => ({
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
    run: RUN,
  });
  return {
    "embedded provenance": () => {
      const profile = syntheticProfile();
      delete profile.validator;
      return strip(profile);
    },
    "provenance beside the media": () => strip(docsProfile()),
    "3d with sidecars and a provenance path": () => {
      const profile = syntheticProfile({
        layout: {
          media: "characters/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
          manifest: "characters/{{spec.assetId}}/manifest.json",
          provenance: "characters/{{spec.assetId}}/provenance.json",
        },
        manifest: {
          assetId: "{{spec.assetId}}",
          eyes: "{{output.eyes?}}",
          clips: "{{output.clips?}}",
          provenancePath: "{{provenancePath}}",
          review: { status: "pending" },
        },
      });
      delete profile.validator;
      return {
        profile,
        spec: { kind: "character-3d", assetId: "fox", fields: {} } as TargetWrite["spec"],
        bibleVersion: "v1",
        output: {
          bytes: syntheticCharacter(),
          mediaType: GLB_MEDIA_TYPE,
          extension: "glb",
          fields: { clips: [{ name: "idle", seconds: 1 }] },
          sidecars: [
            {
              name: "fox.eyes.png",
              bytes: SIDE,
              mediaType: "image/png",
              field: "eyes",
              extra: { material: "eyes" },
            },
          ],
        },
        provenance: { ...provenance, generator: "model3d" },
        run: RUN,
      };
    },
  };
}

/**
 * The sha256 of every file each case writes. Hand-off through presets must write exactly these
 * bytes; the media carry the provenance's models and the sha256 of the record's calls in the mark.
 */
const BASE: Record<string, Record<string, string>> = {
  "embedded provenance": {
    "assets/source/fern/shelter.png":
      "eae29499d87e74eb3220cb196396ece765051c893484ecc55d1063f51b879b35",
    "assets/manifests/fern/shelter.json":
      "74e42563b62f23b78323fd4f6f907a1f61cc76f35e104565b83b02501f8e7733",
  },
  "provenance beside the media": {
    "assets/source/fern/shelter.png":
      "eae29499d87e74eb3220cb196396ece765051c893484ecc55d1063f51b879b35",
    "assets/source/fern/shelter.png.provenance.json":
      "69ba466f7b597a2e4b4e9bbafeec1e89e7c8843ba6408438d5898a1a50d2699b",
    "assets/manifests/fern/shelter.json":
      "e770445618e3a9a3caa9a060d61a1490699989407fb6a0d6138ce391787aca04",
  },
  "3d with sidecars and a provenance path": {
    "characters/fox/fox.eyes.png":
      "ab0c481cf022d98577c408dea3099b6be87187c2ce25937b00a7d160e4e94306",
    "characters/fox/fox.glb": "830d5d02aebcdf9db8e0f17894c23e7f5a388bc5831b8958126ec1904d127fd9",
    "characters/fox/manifest.json":
      "31d89ca5c905719f338c40992c83bf1148759f33f7ac03406d875f3a1b455c5f",
    "characters/fox/provenance.json":
      "c079a6364f9a15eaf50a2da1fca7f6df319f722b31a329c9f607a1d953e601fb",
  },
};

/** The PNG with its C2PA manifest chunk (`caBX`) taken out and every other chunk as it was. */
function withoutManifest(png: Uint8Array): Uint8Array {
  const bytes = Buffer.from(png);
  const kept: Buffer[] = [bytes.subarray(0, 8)];
  for (let at = 8; at < bytes.length; ) {
    const size = 12 + bytes.readUInt32BE(at);
    if (bytes.toString("latin1", at + 4, at + 8) !== "caBX")
      kept.push(bytes.subarray(at, at + size));
    at += size;
  }
  return new Uint8Array(Buffer.concat(kept));
}

/**
 * Each written file's sha256, with the C2PA content credentials taken out, so the hashes
 * stay those of the files before signing. A signed image counts as its bytes on disk without the
 * manifest chunk, once that file is checked against the signed one: the same decoded pixels, the
 * same IPTC mark, and the bytes the manifest says it was signed over. Only a JSON file that holds
 * a `contentCredentials` record or a signed image's sha256 is re-serialised, with that record
 * removed and that sha256 read as the unsigned one; every other file is hashed as written.
 */
async function filesUnder(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const signed = new Map<string, string>();
  const entries = (await readdir(dir, { recursive: true, withFileTypes: true })).filter(
    (entry) =>
      entry.isFile() &&
      // The library's card, review record, indexes, log and credits report are covered elsewhere.
      !entry.name.endsWith(".md") &&
      !entry.name.endsWith(".review.json") &&
      entry.name !== "credits.report.json",
  );
  for (const entry of entries) {
    const full = join(entry.parentPath, entry.name);
    const rel = relative(dir, full).replaceAll("\\", "/");
    const bytes = new Uint8Array(await readFile(full));
    out[rel] = sha256(bytes);
    const type = markableMediaType(entry.name);
    const read = type && canCarryCredentials(type) ? await readCredentials(bytes, type) : undefined;
    if (read === undefined || type === undefined) continue;
    assert.equal(type, "image/png", `${rel}: the fixtures sign PNGs only`);
    const unsigned = withoutManifest(bytes);
    assert.deepEqual(decodeImage(bytes), decodeImage(unsigned), `${rel}: pixels`);
    assert.equal(readDigitalSourceType(bytes, type), readDigitalSourceType(unsigned, type), rel);
    assert.equal(readMarkedModels(bytes, type), readMarkedModels(unsigned, type), rel);
    assert.equal(read.inputSha256, sha256(unsigned), `${rel}: the bytes signed over`);
    signed.set(sha256(bytes), sha256(unsigned));
    out[rel] = sha256(unsigned);
  }
  for (const entry of entries.filter((e) => e.name.endsWith(".json"))) {
    const full = join(entry.parentPath, entry.name);
    const text = await readFile(full, "utf8");
    const touched =
      text.includes('"contentCredentials"') ||
      text.includes('"binding"') ||
      [...signed.keys()].some((h) => text.includes(h));
    if (!touched) continue;
    let replaced = text;
    for (const [from, to] of signed) replaced = replaced.replaceAll(from, to);
    const json = JSON.stringify(
      JSON.parse(replaced, (key, value: unknown) =>
        // The binding covers the signed bytes and record; provenance-binding.test.ts checks it.
        key === "contentCredentials" || key === "binding" ? undefined : value,
      ),
      null,
      2,
    );
    out[relative(dir, full).replaceAll("\\", "/")] = sha256(Buffer.from(`${json}\n`));
  }
  return out;
}

async function target(): Promise<string> {
  return mkdtemp(join(tmpdir(), "assetgrove-presets-"));
}

test("init manifests derive the source kind from provenance for every preset", async () => {
  for (const [name, preset] of Object.entries(PROFILE_PRESETS)) {
    const model = name === "model-3d";
    for (const kind of ["human-made", "generated"]) {
      const write =
        cases()[model ? "3d with sidecars and a provenance path" : "embedded provenance"]!();
      if (model)
        write.output.fields = {
          bounds: {},
          triangles: 12,
          textureMaxPx: 32,
          materials: 1,
          bones: 1,
          lods: 1,
        };
      if (kind === "human-made")
        write.provenance = {
          ...provenance,
          digitalSourceType: DIGITAL_SOURCE_TYPES.human,
          origin: { kind: "human-made", evidence: "painted by hand" },
        };
      const result = await writeToTarget({
        ...write,
        profile: preset(),
        targetDir: await target(),
      });
      const manifest = JSON.parse(await readFile(result.manifestPath, "utf8"));
      assert.equal(manifest.source.kind, kind, name);
    }
  }
});

test("the default manifest omits review state", async () => {
  const write = cases()["embedded provenance"]!();
  const result = await writeToTarget({
    ...write,
    profile: PROFILE_PRESETS["sprite-32"]!(),
    targetDir: await target(),
  });
  const manifest = JSON.parse(await readFile(result.manifestPath, "utf8"));
  assert.equal(manifest.review, undefined);
});

test("configured signing covers a preset PNG even when the GLB has no sidecars", async () => {
  await useSigning();
  const write = cases()["3d with sidecars and a provenance path"]!();
  delete write.output.sidecars;
  const content = embedDigitalSourceType(
    SIDE,
    "image/png",
    DIGITAL_SOURCE_TYPES.generated,
    provenance,
  );
  const preset: HandoffPreset = {
    name: "ext:image",
    optionsSchema: z.strictObject({}),
    write: async () => [{ path: "fox.png", content }],
    check: async () => [],
  };
  write.profile.handoff = [{ preset: "manifest" }, { preset: preset.name }];
  const registry = { presets: new Map([...PRESETS, [preset.name, preset]]) };
  const result = await writeToTarget({ ...write, registry, targetDir: await target() });
  assert.deepEqual(result.contentCredentials?.files, ["fox.png"]);
});

test("existing fixtures produce byte-identical manifests through the manifest preset", async () => {
  await useSigning();
  for (const [name, make] of Object.entries(cases())) {
    const implicit = await target();
    await writeToTarget({ ...make(), targetDir: implicit });
    const files = await filesUnder(implicit);
    assert.deepEqual(files, BASE[name], name);

    const explicit = await target();
    const write = make();
    write.profile = { ...write.profile, handoff: [{ preset: "manifest" }] };
    const result = await writeToTarget({ ...write, targetDir: explicit });
    assert.deepEqual(await filesUnder(explicit), files, `${name}, named in handoff`);
    assert.equal(result.handoff.length, 1);
    assert.equal(result.handoff[0]!.preset, "manifest");
    assert.deepEqual(result.handoff[0]!.files, [
      relative(explicit, result.manifestPath).replaceAll("\\", "/"),
    ]);
  }
});

test("a spec with an action but no facing is refused before anything is written", async () => {
  const dir = await target();
  const write = cases()["embedded provenance"]!();
  await assert.rejects(
    writeToTarget({ ...write, spec: { ...write.spec, action: "walk" }, targetDir: dir }),
    (error: unknown) =>
      failureOutcome(error).exitCode === 2 &&
      /the spec: facing must be one of/.test((error as Error).message),
  );
  assert.deepEqual(await readdir(dir), []);
});

function cli(args: string[]): Promise<Result> {
  return callCli(args, { process: true, cwd: root, env: process.env });
}

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
function doc(result: Result): Record<string, any> {
  return JSON.parse(result.stdout);
}

/** A validator that leaves a mark in the target when it runs. */
const MARKING_VALIDATOR = [
  process.execPath,
  "-e",
  "require('node:fs').writeFileSync('validator-ran', '')",
  "{{manifest}}",
];

/** Stages one candidate through the CLI with `profile`, and returns a `pick` of it. */
async function stagedPick(change: (profile: TargetProfile) => void) {
  const world = await syntheticWorld();
  gitTarget(world.targetDir);
  world.profile.validator = { command: MARKING_VALIDATOR };
  change(world.profile);
  approveProfile(world.profile, { targetDir: world.targetDir });
  const spec = join(world.dir, "spec.json");
  const bible = join(world.bibleDir, "BIBLE.md");
  const profile = join(world.dir, "profile.json");
  await writeFile(spec, JSON.stringify(shelterSpec));
  await writeStyleBible(bible, world.bible);
  await writeFile(profile, JSON.stringify(world.profile));
  const base = ["--spec", spec, "--bible", bible, "--profile", profile, "--runs", world.runsDir];
  const staged = await cli([
    "stage",
    ...base,
    "--candidates",
    "1",
    "--provider-script",
    passingScript,
    "--json",
  ]);
  assert.equal(staged.code, 0, staged.stderr);
  const runDir = doc(staged)["runDir"] as string;
  const run = () =>
    cli(["pick", "--run", runDir, "--candidate", "c1", "--target", world.targetDir, "--json"]);
  return { world, runDir, run };
}

/** Core's presets and a loaded extension's preset whose check always finds a problem. */
const failingRegistry: PresetRegistry = {
  presets: new Map([
    ...PRESETS,
    [
      "ext:fail",
      {
        name: "ext:fail",
        optionsSchema: z.strictObject({}),
        write: async () => [{ path: "fail.txt", content: "x\n" }],
        check: async () => ["fail.txt reads back wrong"],
      } satisfies HandoffPreset,
    ],
  ]),
};

/** A hand-off list whose second preset's check fails (under `failingRegistry`). */
function failingCheck(profile: TargetProfile): void {
  profile.handoff = [{ preset: "manifest" }, { preset: "ext:fail" }];
}

test("1329-1 a failed pick restores replaced files and removes new hand-off files", async () => {
  const { world, runDir } = await stagedPick((profile) => {
    failingCheck(profile);
    profile.layout.provenance = "record.json";
  });
  const targetDir = realpathSync(world.targetDir);
  const media = join(targetDir, "assets/source/fern/shelter.png");
  await mkdir(join(targetDir, "assets/source/fern"), { recursive: true });
  await writeFile(media, "old media");
  await writeFile(join(targetDir, "fail.txt"), "staged");
  git(targetDir, ["add", "fail.txt"]);
  await writeFile(join(targetDir, "fail.txt"), "working");
  const status = () => git(targetDir, ["status", "--porcelain", "--untracked-files=all"]);
  const before = status();
  await assert.rejects(
    pick({ runDir, candidateId: "c1", targetDir, registry: failingRegistry }),
    (error) => failureOutcome(error).error?.code === "handoff_check_failed",
  );
  assert.equal(status(), before);
  assert.equal(await readFile(media, "utf8"), "old media");
  assert.equal(await readFile(join(targetDir, "fail.txt"), "utf8"), "working");
  assert.equal(existsSync(join(targetDir, "assets/manifests/fern/shelter.json")), false);
  assert.equal(existsSync(join(targetDir, "record.json")), false);
});

test("a preset whose check fails exits 6 handoff_check_failed listing problems, and the validator does not run", async () => {
  const { world, runDir } = await stagedPick(failingCheck);
  const outcome = failureOutcome(
    await pick({
      runDir,
      candidateId: "c1",
      targetDir: world.targetDir,
      registry: failingRegistry,
    }).then(
      () => undefined,
      (e: unknown) => e,
    ),
  );
  assert.equal(outcome.exitCode, 6);
  assert.equal(outcome.error?.code, "handoff_check_failed");
  assert.ok((outcome.error?.problems ?? []).length > 0);
  for (const p of outcome.error?.problems ?? []) {
    assert.equal(p.preset, "ext:fail");
    assert.equal(typeof p.problem, "string");
  }
  assert.equal(existsSync(join(world.targetDir, "validator-ran")), false);
  const record = JSON.parse(await readFile(join(runDir, "run.json"), "utf8"));
  assert.equal(record.picked, undefined);

  // The same profile without the clash passes its check and runs the validator.
  const ok = await stagedPick(() => {});
  const passed = await ok.run();
  assert.equal(passed.code, 0, passed.stderr);
  assert.ok(existsSync(join(ok.world.targetDir, "validator-ran")));
  assert.deepEqual(
    doc(passed)["handoff"].map((h: { preset: string }) => h.preset),
    ["manifest"],
  );
});

test("a preset's warnings are listed under its handoff entry and never fail the hand-off", async () => {
  const seen: string[] = [];
  const warning = (lines: string[]): PresetRegistry => ({
    presets: new Map([
      ...PRESETS,
      [
        "ext:warn",
        {
          name: "ext:warn",
          optionsSchema: z.strictObject({}),
          write: async () => [{ path: "warn.txt", content: "x\n" }],
          check: async () => [],
          // It reads the target as written: the file its write returned is there.
          warnings: async (_ctx, _options, read) => {
            seen.push(new TextDecoder().decode(await read("warn.txt")));
            return lines;
          },
        } satisfies HandoffPreset,
      ],
    ]),
  });
  for (const lines of [["the engine filters linearly"], []]) {
    const { world, runDir } = await stagedPick((profile) => {
      profile.handoff = [{ preset: "manifest" }, { preset: "ext:warn" }];
    });
    const result = await pick({
      runDir,
      candidateId: "c1",
      targetDir: world.targetDir,
      registry: warning(lines),
    });
    assert.ok(existsSync(join(world.targetDir, "validator-ran")));
    // A preset without warnings lists none.
    // biome-ignore lint/suspicious/noNonNullAssertedOptionalChain: a missing entry fails the test
    assert.equal(result.handoff?.[0]!.warnings, undefined);
    assert.deepEqual(result.handoff?.[1], {
      preset: "ext:warn",
      files: ["warn.txt"],
      ...(lines.length > 0 && { warnings: lines }),
    });
  }
  assert.deepEqual(seen, ["x\n", "x\n"]);
});

test("invalid preset options exit 2 with nothing written", async () => {
  for (const handoff of [
    [{ preset: "manifest", options: { pretty: false } }],
    [{ preset: "no-such-preset" }],
    [],
  ]) {
    const { world, run } = await stagedPick((profile) => {
      profile.handoff = handoff as TargetProfile["handoff"];
    });
    const r = await run();
    assert.equal(r.code, 2, `${JSON.stringify(handoff)}: ${r.stderr}`);
    assert.equal(doc(r)["error"].code, "invalid_input");
    assert.deepEqual(
      await readdir(world.targetDir),
      [".git", ".gitattributes"],
      JSON.stringify(handoff),
    );
  }
});

/** A staged character-3d run, picked in process. */
async function staged3d(change: (profile: TargetProfile) => void, registry?: PresetRegistry) {
  const dir = await target();
  const runDir = join(dir, "run");
  const targetDir = join(dir, "target");
  await mkdir(runDir, { recursive: true });
  gitTarget(targetDir);
  const glb = syntheticCharacter();
  await writeFile(join(runDir, "fox.glb"), glb);
  const candidate: StagedCandidate = {
    id: "c1",
    file: "fox.glb",
    mediaType: GLB_MEDIA_TYPE,
    extension: "glb",
    sha256: sha256(glb),
    reasons: [],
    fields: {},
    provenance: { ...provenance, generator: "model3d" },
  };
  const profile = syntheticProfile({
    layout: {
      media: "characters/{{spec.assetId}}/{{spec.assetId}}.{{output.extension}}",
      manifest: "characters/{{spec.assetId}}/manifest.json",
    },
    manifest: { assetId: "{{spec.assetId}}", review: { status: "pending" } },
    validator: { command: MARKING_VALIDATOR },
    model3d: {} as TargetProfile["model3d"],
  });
  change(profile);
  approveProfile(profile, { targetDir });
  const record: RunRecord = {
    runId: "r1",
    createdAt: "2026-01-01T00:00:00.000Z",
    spec: { kind: "character-3d", assetId: "fox", fields: {} } as RunRecord["spec"],
    specDir: dir,
    profile,
    bibleVersion: "v1",
    capUsd: 1,
    estimateUsd: 0,
    spentUsd: 0,
    requested: 1,
    candidates: [candidate],
    filtered: 0,
    errors: [],
  };
  await writeRun(runDir, record);
  return {
    targetDir,
    run: () => pick({ runDir, candidateId: "c1", targetDir, ...(registry && { registry }) }),
  };
}

/** An imported, confirmed sheet, written in process. */
async function confirmedImport(
  change: (profile: TargetProfile) => void,
  registry?: PresetRegistry,
) {
  const dir = await target();
  const targetDir = join(dir, "target");
  gitTarget(targetDir);
  const profile = syntheticProfile({ validator: { command: MARKING_VALIDATOR } });
  change(profile);
  approveProfile(profile, { targetDir });
  const sheet = syntheticSheet();
  const call = new Caller({
    provider: new ScriptedProvider({
      image: () => ({ images: [], costUsd: 0 }),
      vision: () => ({
        text: JSON.stringify({
          families: [{ name: "idle", frames: [1, 2, 3, 4], reason: "standing still" }],
          unassigned: [],
        }),
        costUsd: 0,
      }),
    }),
    providerName: "scripted",
    budget: new Budget(5),
    routes: defaultRoutes,
  });
  const { importDir, grouping } = await importSheet({
    digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
    sheet: sheet.png,
    sheetPath: "sheets/synthetic.png",
    tool: "synthetic",
    assetId: "fern",
    profile,
    importsDir: join(dir, "imports"),
    importId: "imp1",
    propose: { call },
  });
  const confirmed: Grouping = {
    ...grouping,
    status: "confirmed",
    families: [grouping.families[0]!],
  };
  return {
    targetDir,
    run: () =>
      writeFamilies({ importDir, grouping: confirmed, targetDir, ...(registry && { registry }) }),
  };
}

test("write-families hands off through a loaded extension's preset", async () => {
  const listPreset: HandoffPreset = {
    name: "ext:list",
    optionsSchema: z.strictObject({}),
    write: async (ctx) => [
      {
        path: "list.txt",
        content: `${String((ctx.context["spec"] as { assetId: string }).assetId)}\n`,
      },
    ],
    check: async () => [],
  };
  const registry: PresetRegistry = { presets: new Map([...PRESETS, ["ext:list", listPreset]]) };
  const useExt = (profile: TargetProfile) => {
    profile.handoff = [{ preset: "manifest" }, { preset: "ext:list" }];
  };
  const families = await confirmedImport(useExt, registry);
  const written = await families.run();
  for (const family of written.families) {
    assert.deepEqual(
      family.result.handoff.map((h) => h.preset),
      ["manifest", "ext:list"],
    );
  }
  assert.equal(await readFile(join(families.targetDir, "list.txt"), "utf8"), "fern\n");

  // Without the registry the same profile names a preset no loaded extension provides.
  const bare = await confirmedImport(useExt);
  const outcome = failureOutcome(
    await bare.run().then(
      () => undefined,
      (e: unknown) => e,
    ),
  );
  assert.equal(outcome.error?.code, "extension_unavailable");
});

test("a character-3d pick and a write-families run go through the same pipeline", async () => {
  // Both hand off through the profile's presets and report them.
  const pick3d = await staged3d(() => {});
  const picked = await pick3d.run();
  assert.deepEqual(
    picked.handoff?.map((h) => h.preset),
    ["manifest"],
  );
  assert.equal(picked.validator?.accepted, true, picked.validator?.output);
  const families = await confirmedImport(() => {});
  const written = await families.run();
  for (const family of written.families) {
    assert.deepEqual(
      family.result.handoff.map((h) => h.preset),
      ["manifest"],
    );
    assert.equal(family.result.validator?.accepted, true, family.result.validator?.output);
  }

  // Both refuse invalid options before writing anything.
  const invalid = (profile: TargetProfile) => {
    profile.handoff = [{ preset: "manifest", options: { unknown: 1 } }];
  };
  for (const make of [staged3d, confirmedImport]) {
    const { targetDir, run } = await make(invalid);
    const outcome = failureOutcome(
      await run().then(
        () => undefined,
        (e: unknown) => e,
      ),
    );
    assert.equal(outcome.exitCode, 2);
    assert.equal(outcome.error?.code, "invalid_input");
    assert.deepEqual(await readdir(targetDir), [".git", ".gitattributes"]);
  }

  // Both stop at a failed check, before the validator.
  for (const make of [staged3d, confirmedImport]) {
    const { targetDir, run } = await make(failingCheck, failingRegistry);
    const outcome = failureOutcome(
      await run().then(
        () => undefined,
        (e: unknown) => e,
      ),
    );
    assert.equal(outcome.exitCode, 6);
    assert.equal(outcome.error?.code, "handoff_check_failed");
    assert.ok((outcome.error?.problems ?? []).length > 0);
    assert.equal(existsSync(join(targetDir, "validator-ran")), false);
  }
});

test("a families preset reads the media bytes of this run's family and of an earlier one", async () => {
  const seen: Array<Array<{ name: string; sha256: string; content?: Uint8Array }>> = [];
  const probe: HandoffPreset = {
    name: "ext:probe",
    optionsSchema: z.strictObject({}),
    scope: "families",
    write: async (ctx) => {
      seen.push(ctx.families.map((f) => ({ name: f.name, sha256: f.sha256, content: f.content })));
      return [];
    },
    check: async () => [],
  };
  const registry: PresetRegistry = { presets: new Map([...PRESETS, ["ext:probe", probe]]) };
  const dir = await target();
  const targetDir = join(dir, "target");
  gitTarget(targetDir);
  const profile = syntheticProfile({ validator: { command: MARKING_VALIDATOR } });
  profile.handoff = [{ preset: "manifest" }, { preset: "ext:probe" }];
  approveProfile(profile, { targetDir });
  const call = new Caller({
    provider: new ScriptedProvider({
      image: () => ({ images: [], costUsd: 0 }),
      vision: () => ({
        text: JSON.stringify({
          families: [
            { name: "idle", frames: [1, 2, 3, 4], reason: "standing still" },
            { name: "walk-right", frames: [5, 6, 7, 8, 9, 10], reason: "walking" },
          ],
          unassigned: [],
        }),
        costUsd: 0,
      }),
    }),
    providerName: "scripted",
    budget: new Budget(5),
    routes: defaultRoutes,
  });
  const { importDir, grouping } = await importSheet({
    digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
    sheet: syntheticSheet().png,
    sheetPath: "sheets/synthetic.png",
    tool: "synthetic",
    assetId: "fern",
    profile,
    importsDir: join(dir, "imports"),
    importId: "imp1",
    propose: { call },
  });
  const [idle, walk] = grouping.families;
  const first = await writeFamilies({
    importDir,
    grouping: { ...grouping, status: "confirmed", families: [idle!] },
    targetDir,
    registry,
  });
  const second = await writeFamilies({
    importDir,
    grouping: { ...grouping, status: "confirmed", families: [walk!] },
    targetDir,
    registry,
  });
  const bytesOf = async (written: typeof first, name: string) =>
    new Uint8Array(await readFile(written.families.find((f) => f.name === name)!.result.mediaPath));
  const idleBytes = await bytesOf(first, "idle");
  const walkBytes = await bytesOf(second, "walk-right");
  assert.deepEqual(
    seen[0]?.map((f) => f.name),
    ["idle"],
  );
  assert.ok(Buffer.from(seen[0]?.[0]?.content ?? []).equals(idleBytes));
  assert.deepEqual(
    seen[1]?.map((f) => f.name),
    ["idle", "walk-right"],
  );
  assert.ok(Buffer.from(seen[1]?.[0]?.content ?? []).equals(idleBytes));
  assert.equal(seen[1]?.[0]?.sha256, sha256(idleBytes));
  assert.ok(Buffer.from(seen[1]?.[1]?.content ?? []).equals(walkBytes));
});
