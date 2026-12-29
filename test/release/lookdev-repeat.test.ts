import { approve, approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { cli } from "../../src/testing/cli.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { sidesBeside } from "../../src/model3d/side-files.ts";
import { parseGlb } from "../../src/model3d/glb.ts";
import { decodeImage, encodePng } from "../../src/image/raster.ts";
import { gitTarget } from "../fixtures/git.ts";
import { syntheticQuadruped } from "../fixtures/quadruped.ts";
import { drawSubject, PALETTE, writeStyleBible } from "../fixtures/synthetic.ts";

const script = fileURLToPath(new URL("../fixtures/lookdev-script.ts", import.meta.url));
const validator = fileURLToPath(new URL("../fixtures/validator-3d.ts", import.meta.url));

async function fixture() {
  approve(script);
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "repeat-look-")));
  const spec = join(dir, "spec.json");
  const bible = join(dir, "BIBLE.md");
  const profile = join(dir, "profile.json");
  await writeFile(
    spec,
    JSON.stringify({ kind: "character-3d", assetId: "kit", subject: "kit", gait: "quadruped" }),
  );
  await writeFile(join(dir, "front.png"), encodePng(drawSubject(64, 0)));
  await writeStyleBible(bible, {
    referenceLicense: "NOASSERTION",
    version: "2026-11-10",
    palette: PALETTE,
    references: [{ path: "front.png", role: "turnaround-front", subject: "kit", view: "front" }],
    perspective: "front.png",
    subjects: { kit: { description: "a small synthetic quadruped" } },
  });
  const model = join(dir, "kit.glb");
  await writeFile(model, syntheticQuadruped({ atlasUvs: true }));
  await writeFile(
    model + ".provenance.json",
    JSON.stringify({ calls: [], digitalSourceType: DIGITAL_SOURCE_TYPES.human }),
  );
  async function look(input: string, seasons: string[], runs: string, dry = false) {
    await writeFile(
      profile,
      JSON.stringify({
        format: "assetgrove-target-profile/2",
        name: "synthetic",
        license: "MIT",
        frames: { width: 32, height: 32 },
        model3d: {
          format: "glb",
          budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
          units: "m",
          turntable: { sizePx: 64 },
          groom: { sizePx: 256, seasons },
        },
        layout: {
          media: "models/{{spec.assetId}}.{{output.extension}}",
          manifest: "models/manifest.json",
        },
        manifest: {
          assetId: "{{spec.assetId}}",
          source: { path: "{{output.path}}", mediaType: "{{output.mediaType}}" },
          license: "{{profile.license}}",
          review: { status: "pending" },
          model: { clips: "{{output.clips}}", bounds: "{{output.bounds}}" },
          contentHash: "{{output.sha256}}",
          groom: "{{output.groom}}",
        },
        review: { path: "review.status", pending: "pending" },
        validator: { command: [process.execPath, validator, "{{manifest}}"] },
      }),
    );
    return cli([
      "look-dev",
      "--model",
      input,
      "--provenance",
      input + ".provenance.json",
      "--spec",
      spec,
      "--bible",
      bible,
      "--profile",
      profile,
      "--runs",
      runs,
      "--provider-script",
      script,
      ...(dry ? ["--dry-run"] : []),
      "--json",
    ]);
  }
  async function pick(runDir: string, target: string) {
    const targetDir = gitTarget(join(dir, target));
    approveProfile(JSON.parse(await readFile(profile, "utf8")), { targetDir });
    const result = await cli([
      "pick",
      "--run",
      runDir,
      "--candidate",
      "c1",
      "--target",
      targetDir,
      "--json",
    ]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    return join(targetDir, "models");
  }
  const first = await look(model, ["summer", "winter"], join(dir, "first"));
  assert.equal(first.code, 0, first.stdout + first.stderr);
  const {
    runDir,
    candidates: [candidate],
  } = JSON.parse(first.stdout);
  const source = await pick(runDir, "original");
  const runs = join(dir, "second");
  return {
    source,
    runs,
    pick,
    runDir,
    candidate,
    repeat: (season = "summer", dry = false) => look(join(source, "kit.glb"), [season], runs, dry),
  };
}

test("a second look-dev stages and hands off the omitted winter maps", async () => {
  const { source, pick, repeat } = await fixture();
  const second = await repeat();
  assert.equal(second.code, 0, second.stdout + second.stderr);
  const {
    runDir,
    candidates: [candidate],
  } = JSON.parse(second.stdout);
  const target = await pick(runDir, "repainted");
  const tint = "kit.tint.winter.png";
  const expected = await readFile(join(source, tint));
  const sides = new Map<string, string>(
    candidate.sidecars.map((s: { name: string; file: string }) => [s.name, s.file]),
  );
  assert.equal(sides.size, candidate.sidecars.length);
  assert.deepEqual(await readFile(join(runDir, sides.get(tint)!)), expected);
  assert.deepEqual(decodeImage(await readFile(join(target, tint))), decodeImage(expected));
  for (const path of [join(runDir, candidate.file), join(target, "kit.glb")]) {
    const glb = parseGlb(await readFile(path));
    const names = glb.json.images!.flatMap((i) => (i.uri ? [i.uri] : []));
    assert.ok(names.includes(tint));
    for (const name of names) {
      assert.ok(sides.has(name), name);
      assert.ok((await readFile(join(target, name))).length > 0);
      assert.ok((await readFile(join(runDir, sides.get(name)!))).length > 0);
    }
  }
  const manifest = JSON.parse(await readFile(join(target, "manifest.json"), "utf8"));
  assert.deepEqual(Object.keys(manifest.groom), ["summer"]);
});

test("a missing inherited tint refuses look-dev before prompt policy", async () => {
  const { source, runs, repeat } = await fixture();
  await unlink(join(source, "kit.tint.winter.png"));
  const result = await repeat();
  assert.equal(result.code, 2, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).error.code, "invalid_input");
  assert.equal(existsSync(runs), false);
});

test("a staged look-dev reads named images by their recorded path and hash", async () => {
  const { runDir, candidate } = await fixture();
  const glb = parseGlb(await readFile(join(runDir, candidate.file)));
  const tint = candidate.sidecars.find((s: { name: string }) => s.name === "kit.tint.winter.png");
  const collect = async () => (await sidesBeside(glb, runDir, candidate.sha256)).map((s) => s.name);
  assert.ok((await collect()).includes(tint.name));
  await writeFile(join(runDir, tint.file), encodePng(drawSubject(64, 0)));
  assert.ok(!(await collect()).includes(tint.name));
});

test("editing an inherited tint changes the dry and executed run directory", async () => {
  const { source, repeat } = await fixture();
  const before = JSON.parse((await repeat()).stdout).runDir;
  const name = "kit.tint.winter.png";
  const bytes = encodePng(drawSubject(64, 0));
  await writeFile(join(source, name), bytes);
  const dry = JSON.parse((await repeat("summer", true)).stdout);
  assert.notEqual(dry.runDir, before);
  const result = await repeat();
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const {
    runDir,
    candidates: [candidate],
  } = JSON.parse(result.stdout);
  assert.equal(runDir, dry.runDir);
  const tint = candidate.sidecars.find((s: { name: string }) => s.name === name);
  assert.deepEqual(new Uint8Array(await readFile(join(runDir, tint.file))), bytes);
});

test("a requested winter coat can regenerate its missing tint", async () => {
  const { source, repeat } = await fixture();
  await unlink(join(source, "kit.tint.winter.png"));
  const result = await repeat("winter");
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.ok(
    JSON.parse(result.stdout).candidates[0].sidecars.some(
      (s: { name: string }) => s.name === "kit.tint.winter.png",
    ),
  );
});
