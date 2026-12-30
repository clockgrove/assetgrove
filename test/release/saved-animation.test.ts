import "../fixtures/temporary-cwd.ts";
import "../fixtures/env.ts";
import { libraryProfile } from "../fixtures/library.ts";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { BUILTIN_TEMPLATES } from "../../src/animation/templates.ts";
import { encodePng } from "../../src/image/raster.ts";
import { libraryConfig, scanCards } from "../../src/library/write.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { sha256 } from "../../src/request.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticStrip } from "../fixtures/strip.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

const frame = { width: 32, height: 32 };
const count = 12;
function walkStrip(playback: boolean) {
  const { strip } = syntheticStrip({ count, frame, style: "flat", motion: "walk" });
  if (playback) {
    const shift = 4 * strip.width * 4;
    strip.data.copyWithin(0, shift);
    strip.data.fill(0, -shift);
  }
  return encodePng(strip);
}
const raised = walkStrip(true),
  grounded = walkStrip(false);
async function walk(playback: object | undefined, override?: number) {
  const w = await syntheticWorld();
  const cycle = playback && !override ? 1200 : 3000;
  const template = {
    ...BUILTIN_TEMPLATES.find((t) => t.name === "walk")!,
    cycleMs: { min: cycle, max: cycle },
  };
  const profile = {
    ...libraryProfile(),
    layout: w.profile.layout,
    animation: { facings: { set: "four" }, templates: [template] },
  };
  const root = libraryConfig(profile, w.targetDir).root;
  await mkdir(root, { recursive: true });
  const bytes = playback ? raised : grounded;
  for (const facing of ["east", "north", "south"]) {
    const id = "fern-walk-" + facing;
    const file = join(root, id + ".png");
    await writeFile(file, bytes);
    const anchor = playback ? { x: 16, y: override ? 23 : 27 } : undefined;
    await writeFile(
      file + ".provenance.json",
      JSON.stringify({
        digitalSourceType: DIGITAL_SOURCE_TYPES.human,
        parameters: { frame, frameCount: count, anchor },
      }),
    );
    const lock = playback ? { frames: { ...frame, count, ...playback } } : {};
    await writeFile(
      join(root, id + ".md"),
      `---
format: assetgrove-card/1
type: Game Asset
title: Fern walk
kind: sprite-strip
subject: fern
animationFamily: walk-${facing}
action: walk
facing: ${facing}
resource: ${id}.png
lock: ${JSON.stringify({ sha256: sha256(bytes), ...lock })}
---
`,
    );
  }
  const spec = join(w.dir, "spec.json");
  const path = join(w.dir, "profile.json");
  await writeFile(path, JSON.stringify(profile));

  await writeFile(
    spec,
    JSON.stringify({
      kind: "sprite-strip",
      assetId: "fern",
      action: "walk",
      template: "walk",
      frames: { count, durationMs: override },
    }),
  );
  const common = ["--profile", path, "--target", w.targetDir, "--spec", spec];
  const runs = ["--runs", w.runsDir, "--json"];
  const qa = [
    "animation-qa",
    ...common,
    ...runs,
    ...["--subject", "fern", "--action", "walk", "--no-vision", "--out", join(w.dir, "qa")],
  ];
  const fill = [
    "fill-facings",
    ...common,
    ...runs,
    ...["--bible", await syntheticBibleMd(w), "--imports", join(w.dir, "imports")],
  ];
  const east = join(root, "fern-walk-east.png");
  const direct = [
    "animation-qa",
    ...["--profile", path, "--spec", spec],
    ...runs,
    ...["--strip", east, "--family", "walk-east", "--no-vision", "--out", join(w.dir, "direct")],
  ];
  return { qa, direct, fill, root, target: w.targetDir };
}

async function check(args: string[]) {
  const r = await cli(args);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const family = JSON.parse(r.stdout).families[0];
  for (const check of ["timing", "ground-contact"])
    assert.equal(family.reasons.find((x: { check: string }) => x.check === check)?.passed, true);
}

async function mirror(args: string[], durationMs: number) {
  const r = await cli(args);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const [west] = JSON.parse(r.stdout).imports;
  assert.equal(west.facing, "west");
  const record = JSON.parse(await readFile(join(west.importDir, "import.json"), "utf8"));
  assert.equal(record.durationMs, durationMs);
  if (durationMs === 250) assert.deepEqual(record.anchor, { x: 16, y: 31 });
  return west.importDir as string;
}

test("saved walk passes at exactly 1200 ms on row 27", async () => {
  const { qa } = await walk({ durationMs: 100 });
  await check(qa);
});

test("direct strip QA uses the matching card time and picked ground point", async () => {
  const { direct } = await walk({ durationMs: 100 });
  await check(direct);
});

test("mirror preserves east timing in the import and written west card", async () => {
  const { fill, target, root } = await walk({ durationMs: 100 });
  const dir = await mirror(fill, 100);
  const path = join(dir, "grouping.json");
  const grouping = JSON.parse(await readFile(path, "utf8"));
  await writeFile(path, JSON.stringify({ ...grouping, status: "confirmed" }));
  const r = await cli(["write-families", "--import", dir, "--target", target, "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(scanCards(root).find((c) => c.facing === "west")?.frames?.durationMs, 100);
});

test("explicit anchor and mirror time win", async () => {
  const { qa, fill } = await walk({ durationMs: 250 }, 150);
  await check([...qa, "--anchor", "16,27"]);
  await mirror(fill, 150);
});

test("missing records use the profile time and bottom centre", async () => {
  const { qa, fill } = await walk(undefined);
  await check(qa);
  await mirror(fill, 250);
});

for (const playback of [
  { durationsMs: Array.from({ length: 12 }, (_, i) => 100 + i) },
  { direction: "reverse" },
])
  test("unsupported mirror playback " + Object.keys(playback)[0], async () => {
    const { fill } = await walk(playback);
    const r = await cli([...fill, "--dry-run"]);
    assert.equal(r.code, 2, r.stdout + r.stderr);
  });

test("per-frame timing wins over a saved uniform time even when all cells agree", async () => {
  const { qa, direct, fill } = await walk({ durationMs: 200, durationsMs: Array(12).fill(100) });
  await check(qa);
  await check(direct);
  assert.equal((await cli([...fill, "--dry-run"])).code, 2);
});
