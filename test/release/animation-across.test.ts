import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { libraryConfig } from "../../src/library/write.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticWorld } from "../fixtures/synthetic.ts";

/** A library holding fern's walk in four facings (south taller by `southExtra` px) and the command's arguments. */
async function actionWorld(southExtra = 8) {
  const w = await syntheticWorld();
  const profile = { ...w.profile, animation: { facings: { set: "four" } } };
  const root = libraryConfig(profile, w.targetDir).root;
  await mkdir(root, { recursive: true });
  const put = async (id: string, facing: string, height: number) => {
    const raster = createRaster(128, 32);
    for (let f = 0; f < 4; f++)
      for (let y = 29 - height; y < 29; y++)
        for (let x = 12; x < 20; x++) setPixel(raster, f * 32 + x, y, [200, 40, 40, 255]);
    await writeFile(join(root, `${id}.png`), encodePng(raster));
    await writeFile(
      join(root, `${id}.png.provenance.json`),
      JSON.stringify({
        digitalSourceType: DIGITAL_SOURCE_TYPES.human,
        parameters: { frame: { width: 32, height: 32 }, frameCount: 4 },
      }),
    );
    await writeFile(
      join(root, `${id}.md`),
      `---\nformat: assetgrove-card/1\ntype: Game Asset\ntitle: Fern walk ${facing}\nkind: sprite-strip\nsubject: fern\nanimationFamily: walk-${facing}\naction: walk\nfacing: ${facing}\nresource: ${id}.png\n---\n`,
    );
  };
  for (const facing of ["north", "east", "south", "west"])
    await put(`fern-walk-${facing}`, facing, facing === "south" ? 12 + southExtra : 12);
  const files = { spec: join(w.dir, "spec.json"), profile: join(w.dir, "profile.json") };
  await writeFile(
    files.spec,
    JSON.stringify({ kind: "sprite-strip", assetId: "fern", action: "walk", template: "none" }),
  );
  await writeFile(files.profile, JSON.stringify(profile));
  approveProfile(profile, { targetDir: w.targetDir });
  const out = join(w.dir, "qa");
  const args = [
    ...["animation-qa", "--target", w.targetDir, "--subject", "fern", "--action", "walk"],
    ...["--profile", files.profile, "--spec", files.spec, "--out", out, "--runs", w.runsDir],
  ];
  return { w, put, out, args };
}

test("across-total refuses when only the across-direction calls exceed the cap", async () => {
  const { args } = await actionWorld(0);
  const dry = [...args, "--dry-run", "--json"];
  const first = await cli(dry);
  assert.equal(first.code, 0, first.stdout + first.stderr);
  const { plan, forecastUsd } = JSON.parse(first.stdout);
  assert.ok(plan.across.estimatedCostUsd > 0);
  const cap = forecastUsd - plan.across.estimatedCostUsd;
  const r = await cli([...dry, "--cap", String(cap)]);
  assert.equal(r.code, 3, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  assert.equal(d.plan.withinCap, false);
  assert.equal(d.plan.estimateUsd, forecastUsd);
  assert.equal(
    d.plan.calls,
    d.jobs.reduce((n: number, j: { count: number }) => n + j.count, 0),
  );
});
