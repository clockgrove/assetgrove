import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fillPlan, mirrorImport, readMirrorSource } from "../../src/animation/fill.ts";
import type { ExistingFamily } from "../../src/animation/fill.ts";
import { facingRequirement } from "../../src/animation/facing.ts";
import type { Facing } from "../../src/animation/facing.ts";
import { InputError } from "../../src/errors.ts";
import { createRaster, decodePng, encodePng, getPixel, setPixel } from "../../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES } from "../../src/metadata.ts";
import { writeFamilies } from "../../src/sheet/import.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

const have = (...facings: Facing[]): ExistingFamily[] =>
  facings.map((facing) => ({
    facing,
    assetId: `hero-walk-${facing}`,
    strip: `/lib/${facing}.png`,
  }));
const plan = (set: "four" | "eight", existing: ExistingFamily[], generate?: Facing[]) =>
  fillPlan({
    subject: "hero",
    action: "walk",
    requirement: { set },
    existing,
    generate,
  });

test("a missing west is mirrored from the east that exists; north and south are generated", () => {
  assert.deepEqual(plan("four", have("east")), [
    { facing: "north", how: "generate" },
    { facing: "south", how: "generate" },
    {
      facing: "west",
      how: "mirror",
      from: {
        facing: "east",
        assetId: "hero-walk-east",
        strip: "/lib/east.png",
      },
    },
  ]);
});

test("a forced facing is generated and its mirror follows it; an unforced pair generates the first", () => {
  const steps = plan("eight", have("south"), ["west"]);
  assert.deepEqual(
    steps.filter((s) => s.facing === "west" || s.facing === "east"),
    [
      { facing: "east", how: "mirror", from: { facing: "west" } },
      { facing: "west", how: "generate" },
    ],
  );
  assert.deepEqual(plan("four", have("north", "south")), [
    { facing: "east", how: "generate" },
    { facing: "west", how: "mirror", from: { facing: "east" } },
  ]);
});

test("a generate entry outside the set is refused", () => {
  const profile = (generate: string[]) => ({
    animation: { facings: { set: "four", generate } },
  });
  assert.throws(() => facingRequirement(profile(["northeast"])), InputError);
  assert.deepEqual(facingRequirement(profile(["west"]))?.generate, ["west"]);
  assert.throws(() => plan("four", [], ["northeast"]), InputError);
});

test("a mirror import flips each frame in place, keeps the frame order and records its source; write-families writes it", async () => {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-mirror-")));
  const frame = 32;
  const strip = createRaster(frame * 3, frame);
  const paint = (x: number, y: number) => setPixel(strip, x, y, [200, 40, 40, 255]);
  // Frame i: a block 6 + 2i wide with a 2px tab standing on its left edge.
  for (let i = 0; i < 3; i++) {
    for (let y = 16; y < 28; y++) for (let x = 2; x < 8 + i * 2; x++) paint(i * frame + x, y);
    for (let y = 6; y < 16; y++) for (let x = 2; x < 4; x++) paint(i * frame + x, y);
  }
  const path = join(dir, "east.png");
  await writeFile(path, encodePng(strip));
  const source = { assetId: "hero-walk-east", strip: path };
  // No provenance and no embedded source type: write-families would refuse the mirror.
  await assert.rejects(
    readMirrorSource(source, { width: 48, height: 48 }),
    /hero-walk-east.*source type/,
  );
  // The source family's own provenance gives its frame size and count, not the request's 48px.
  await writeFile(
    `${path}.provenance.json`,
    JSON.stringify({
      digitalSourceType: DIGITAL_SOURCE_TYPES.human,
      parameters: {
        frame: { width: frame, height: frame },
        frameCount: 3,
        anchor: { x: 15, y: 27 },
      },
    }),
  );
  const read = await readMirrorSource(source, { width: 48, height: 48 });
  assert.deepEqual([read.frame, read.frameCount], [{ width: frame, height: frame }, 3]);
  const { importDir, grouping, record } = await mirrorImport({
    strip: path,
    read,
    source: { assetId: "hero-walk-east", facing: "east" },
    action: "walk",
    subject: "hero",
    profile: syntheticProfile(),
    importsDir: join(dir, "imports"),
    template: "none",
  });
  assert.equal(record.spec?.facing, "west");
  assert.deepEqual(record.mirrorSource, {
    assetId: "hero-walk-east",
    facing: "east",
    sha256: read.sha256,
  });
  assert.equal(grouping.status, "proposed");
  assert.deepEqual(grouping.families[0]?.anchor, { x: frame - 1 - 15, y: 27 });
  assert.deepEqual(grouping.families[0]?.frame, { width: frame, height: frame });
  const written = JSON.parse(await readFile(join(importDir, "grouping.json"), "utf8"));
  assert.deepEqual(
    written.families.map(
      (f: { name: string; frames: number[]; facing: string; template: string }) => [
        f.name,
        f.frames,
        f.facing,
        f.template,
      ],
    ),
    [["walk-west", [1, 2, 3], "west", "none"]],
  );
  for (const f of record.frames) {
    const out = decodePng(new Uint8Array(await readFile(join(importDir, f.file))));
    const row = (y: number) =>
      Array.from({ length: out.width }, (_, x) => x).filter((x) => getPixel(out, x, y)[3] !== 0);
    const rows = Array.from({ length: out.height }, (_, y) => y).filter((y) => row(y).length > 0);
    const top = row(rows[0] as number);
    const bottom = row(rows.at(-1) as number);
    assert.equal(bottom.length, 4 + f.id * 2);
    assert.ok(Math.min(...top) >= Math.max(...bottom) - 1);
  }
  const profile = syntheticProfile();
  approveProfile(profile, { targetDir: join(dir, "game") });
  const out = await writeFamilies({
    importDir,
    grouping: { ...written, status: "confirmed" },
    targetDir: join(dir, "game"),
  });
  // Written as drawn: each frame of the written strip is the source's, flipped in place.
  const writtenStrip = decodePng(
    new Uint8Array(await readFile(out.families[0]?.result.mediaPath as string)),
  );
  assert.equal(writtenStrip.width, strip.width);
  for (let y = 0; y < frame; y++)
    for (let x = 0; x < strip.width; x++) {
      const base = x - (x % frame);
      assert.deepEqual(
        getPixel(writtenStrip, x, y),
        getPixel(strip, base + frame - 1 - (x - base), y),
      );
    }
  // The provenance, in its own file or in the manifest, names the mirrored source and its type.
  const { provenancePath, manifestPath } = out.families[0]?.result ?? {};
  const provenance = await readFile((provenancePath ?? manifestPath) as string, "utf8");
  const found: unknown[] = [];
  JSON.parse(provenance, (key, value) => (key === "mirrorSource" && found.push(value), value));
  assert.deepEqual(found, [record.mirrorSource]);
  assert.ok(provenance.includes(DIGITAL_SOURCE_TYPES.human));
});
