import { approve, approveProfile } from "./env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { cli } from "../../src/testing/cli.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { encodePng } from "../../src/image/raster.ts";
import { gitTarget } from "./git.ts";
import { syntheticQuadruped } from "./quadruped.ts";
import { drawSubject, PALETTE, writeStyleBible } from "./synthetic.ts";

const script = fileURLToPath(new URL("./lookdev-script.ts", import.meta.url));
const validator = fileURLToPath(new URL("./validator-3d.ts", import.meta.url));

export async function lookdevModel() {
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
    dir,
    spec,
    profile,
    source,
    runs,
    pick,
    runDir,
    candidate,
    repeat: (season = "summer", dry = false) => look(join(source, "kit.glb"), [season], runs, dry),
  };
}
