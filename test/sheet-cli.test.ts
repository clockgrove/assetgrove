// suite: spine:sheet-animation
import "./fixtures/env.ts";
import { approveProfile } from "./fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cli } from "../src/testing/cli.ts";
import { createRaster, encodePng } from "../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES } from "../src/metadata.ts";
import type { Grouping } from "../src/sheet/types.ts";
import { syntheticSheet } from "./fixtures/sheet.ts";
import { syntheticProfile } from "./fixtures/synthetic.ts";

type Env = NodeJS.ProcessEnv;

/** Runs the CLI and returns its output; a nonzero exit fails the test. */
async function exec(args: string[], env?: Env): Promise<{ stdout: string; stderr: string }> {
  const result = await cli(args, env === undefined ? {} : { env });
  assert.equal(result.code, 0, result.stdout + result.stderr);
  return result;
}

/** Runs the CLI expecting a nonzero exit, and returns the result. */
async function fails(args: string[], env?: Env) {
  const result = await cli(args, env === undefined ? {} : { env });
  assert.notEqual(result.code, 0, result.stdout);
  return result;
}

test("the CLI imports a sheet, refuses an unconfirmed grouping and writes the confirmed families", async () => {
  const root = await mkdtemp(join(tmpdir(), "assetgrove-cli-"));
  const target = join(root, "target");
  await mkdir(target);
  approveProfile(syntheticProfile(), { targetDir: target });
  await writeFile(join(root, "sheet.png"), syntheticSheet().png);
  const base = syntheticProfile();
  const profile = {
    ...base,
    style: { alpha: { mode: "soft" }, color: { rule: "full" } },
    manifest: {
      ...(base.manifest as Record<string, unknown>),
      style: "{{profile.style?}}",
    },
  };
  await writeFile(join(root, "profile.json"), JSON.stringify(profile));
  const env = { ...process.env, VERCEL_AI_GATEWAY_API_KEY: "" };

  const refusedType = await fails(
    [
      "import",
      "--sheet",
      join(root, "sheet.png"),
      "--profile",
      join(root, "profile.json"),
      "--asset",
      "fern",
      "--tool",
      "hand drawn",
      "--no-propose",
      "--digital-source-type",
      "unknown",
    ],
    env,
  );
  assert.match(refusedType.stdout + refusedType.stderr, /invalid --digital-source-type/);

  const imported = await exec(
    [
      "import",
      ...["--sheet", join(root, "sheet.png"), "--profile", join(root, "profile.json")],
      ...[
        "--asset",
        "fern",
        "--tool",
        "hand drawn",
        "--no-propose",
        "--digital-source-type",
        "digitalCreation",
      ],
      ...["--imports", join(root, "imports"), "--json"],
    ],
    env,
  );
  const record = JSON.parse(imported.stdout) as {
    importDir: string;
    frames: unknown[];
    digitalSourceType: string;
  };
  assert.equal(record.frames.length, 16);
  assert.equal(record.digitalSourceType, DIGITAL_SOURCE_TYPES.human);
  const groupingPath = join(record.importDir, "grouping.json");
  const proposal = JSON.parse(await readFile(groupingPath, "utf8")) as Grouping;
  assert.equal(proposal.status, "proposed");

  const writeArgs = (grouping: string) => [
    "write-families",
    ...["--import", record.importDir, "--target", target, "--grouping", grouping],
  ];
  const unconfirmed = await fails(writeArgs(groupingPath), env);
  assert.match(unconfirmed.stdout + unconfirmed.stderr, /confirmed/);

  const confirmed: Grouping = {
    ...proposal,
    status: "confirmed",
    families: [
      { name: "walk-right", frames: [5, 6, 7, 8, 9, 10], reason: "legs swing, facing right" },
      { name: "walk-left", mirrorOf: "walk-right", reason: "mirror of walk-right" },
    ],
  };
  const confirmedPath = join(root, "confirmed.json");
  await writeFile(confirmedPath, JSON.stringify(confirmed));
  const { stdout } = await exec(writeArgs(confirmedPath), env);
  assert.match(stdout, /walk-right: 6 frames, jitter 0\.\d\d px/);
  assert.match(stdout, /walk-left: 6 frames \(mirrored\)/);
  assert.match(stdout, /target validator accepted it/);
  assert.doesNotMatch(stdout, /REJECTED/);
  const manifest = JSON.parse(
    await readFile(join(target, "assets/manifests/fern/walk-left.json"), "utf8"),
  );
  assert.equal(manifest.review.status, "pending");
  assert.equal(manifest.provenance.generated.digitalSourceType, DIGITAL_SOURCE_TYPES.human);
});

test("import --frames refuses a sheet that slices into another count (exit 2)", async () => {
  const root = await mkdtemp(join(tmpdir(), "assetgrove-cli-"));
  await writeFile(join(root, "sheet.png"), syntheticSheet().png);
  await writeFile(join(root, "profile.json"), JSON.stringify(syntheticProfile()));
  const runArgs = (frames: string) => [
    "import",
    ...["--sheet", join(root, "sheet.png"), "--profile", join(root, "profile.json")],
    ...["--asset", "fern", "--tool", "hand drawn", "--no-propose", "--frames", frames],
    ...["--imports", join(root, "imports"), "--json"],
  ];
  const ok = JSON.parse((await exec(runArgs("16"))).stdout) as { frames: unknown[] };
  assert.equal(ok.frames.length, 16);
  const refused = await cli(runArgs("17"));
  assert.equal(refused.code, 2);
  const doc = JSON.parse(refused.stdout) as { error: { code: string; message: string } };
  assert.equal(doc.error.code, "invalid_input");
  assert.match(doc.error.message, /found 16 figures on the sheet where 17 are asked for/);
});

async function opaqueImport(extra: string[] = [], interiorAlpha = 255) {
  const root = await mkdtemp(join(tmpdir(), "assetgrove-cli-"));
  // The palette maps each figure's pale edge back to the opaque background colour.
  const sheet = createRaster(256, 64);
  for (let i = 0; i < sheet.data.length; i += 4) sheet.data.set([250, 250, 250, 255], i);
  for (let c = 0; c < 4; c++)
    for (let y = 8; y < 56; y++)
      for (let x = 16; x < 48; x++) {
        const rim = y < 11 || y >= 53 || x < 19 || x >= 45;
        sheet.data.set(rim ? [190, 190, 190, 255] : [90, 60, 40, 255], (y * 256 + c * 64 + x) * 4);
      }
  sheet.data[(24 * sheet.width + 32) * 4 + 3] = interiorAlpha;
  await writeFile(join(root, "sheet.png"), encodePng(sheet));
  const style = { color: { rule: "palette", palette: ["#fafafa", "#5a3c28"] } };
  await writeFile(join(root, "profile.json"), JSON.stringify({ ...syntheticProfile(), style }));
  return cli([
    "import",
    ...["--sheet", join(root, "sheet.png"), "--profile", join(root, "profile.json")],
    ...["--asset", "fern", "--tool", "hand drawn", "--no-propose"],
    ...["--digital-source-type", "digitalCreation"],
    ...["--imports", join(root, "imports"), "--json", ...extra],
  ]);
}

test("import --max-halo sets the matte checks' limit for a style whose figures carry a pale rim", async () => {
  const run = async (extra: string[]) => {
    const { stdout, code } = await opaqueImport(extra);
    if (extra.length) assert.equal(code, 0, stdout);
    return JSON.parse(stdout) as {
      frames: Array<{ checks: Array<{ check: string; passed: boolean; reason: string }> }>;
      steps: Array<{ op: string; params?: Record<string, unknown> }>;
    };
  };
  // The default limit (0.5%) fails every frame on its rim, so write-families would refuse them all.
  const strict = await run([]);
  assert.equal(strict.frames.length, 4);
  for (const f of strict.frames) {
    const halo = f.checks.find((c) => c.check === "halo")!;
    assert.equal(halo.passed, false);
    assert.match(halo.reason, /the limit is 0\.50%/);
  }
  // This target's style allows the rim: the person sets the limit, and it is recorded.
  const relaxed = await run(["--max-halo", "1"]);
  for (const f of relaxed.frames) {
    const halo = f.checks.find((c) => c.check === "halo")!;
    assert.equal(halo.passed, true, halo.reason);
    assert.match(halo.reason, /the limit is 100\.00%/);
  }
  assert.equal(relaxed.steps.find((s) => s.op === "matte")?.params?.["maxHaloFraction"], 1);
});

test("import detects opaque residue despite a partially transparent interior pixel", async () => {
  const { code, stdout } = await opaqueImport([], 254);
  assert.equal(code, 5);
  const { frames } = JSON.parse(stdout);
  assert.equal(frames[0].quality.haloPixels, 164);
  assert.equal(frames[0].checks.find((c: { check: string }) => c.check === "halo").passed, false);
});

test("import reports failed checks by frame", async () => {
  const { code, stdout } = await opaqueImport();
  assert.equal(code, 5, stdout);
  const result = JSON.parse(stdout);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "qa_found_nothing");
  assert.deepEqual(
    result.failed.map((f: { frame: number; checks: { check: string }[] }) => [
      f.frame,
      f.checks.map((c) => c.check),
    ]),
    [1, 2, 3, 4].map((id) => [id, ["halo", "background"]]),
  );
});
