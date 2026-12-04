import "../fixtures/env.ts";
import { approveProfile } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { libraryConfig } from "../../src/library/write.ts";
import { cli } from "../../src/testing/cli.ts";
import { approve } from "../fixtures/env.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

/** A library holding fern's east walk, a profile that sets four facings and the command's arguments. */
async function world() {
  const w = await syntheticWorld();
  const profile = { ...w.profile, animation: { facings: { set: "four" } } };
  const root = libraryConfig(profile, w.targetDir).root;
  await mkdir(root, { recursive: true });
  const strip = createRaster(128, 32);
  for (let f = 0; f < 4; f++)
    for (let y = 8; y < 28; y++)
      for (let x = 6; x < 14 + f * 2; x++) setPixel(strip, f * 32 + x, y, [200, 40, 40, 255]);
  await writeFile(join(root, "fern-walk-east.png"), encodePng(strip));
  await writeFile(
    join(root, "fern-walk-east.md"),
    "---\nformat: assetgrove-card/1\ntype: Game Asset\ntitle: Fern walk east\nkind: sprite-strip\nsubject: fern\nanimationFamily: walk-east\naction: walk\nfacing: east\nresource: fern-walk-east.png\n---\n",
  );
  const files = {
    spec: join(w.dir, "spec.json"),
    bible: await syntheticBibleMd(w),
    profile: join(w.dir, "profile.json"),
  };
  await writeFile(
    files.spec,
    JSON.stringify({
      kind: "sprite-strip",
      assetId: "fern",
      action: "walk",
      template: "none",
      frames: { count: 6 },
    }),
  );
  await writeFile(files.profile, JSON.stringify(profile));
  approveProfile(profile, { targetDir: w.targetDir });
  const args = [
    ...["fill-facings", "--target", w.targetDir, "--spec", files.spec, "--bible", files.bible],
    ...["--profile", files.profile, "--runs", w.runsDir, "--imports", join(w.dir, "imports")],
  ];
  return { w, args };
}

const png = Buffer.from(
  syntheticSheet({ families: [{ name: "walk", count: 6, facing: 1, walk: false }] }).png,
).toString("base64");

test("fill-facings --dry-run mirrors the west of the east that exists, generates north and south and spends nothing", async () => {
  const { w, args } = await world();
  const r = await cli([...args, "--dry-run", "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  assert.deepEqual(
    d.steps.map((s: { facing: string; how: string; from?: { assetId: string } }) => [
      s.facing,
      s.how,
      s.from?.assetId,
    ]),
    [
      ["north", "generate", undefined],
      ["south", "generate", undefined],
      ["west", "mirror", "fern-walk-east"],
    ],
  );
  assert.equal(d.plan.sheets, 2);
  assert.equal(
    d.plan.perCall.filter((c: { operation: string }) => c.operation === "sheet").length,
    2,
  );
  assert.equal((await readdir(w.dir)).includes("imports"), false);
});

test("fill-facings generates each missing direction and imports the west as a mirror of the library's east", async () => {
  const { w, args } = await world();
  const path = join(w.dir, "script.mjs");
  await writeFile(
    path,
    `export default { image: () => ({ images: [{ mediaType: "image/png", bytes: Uint8Array.from(Buffer.from("${png}", "base64")) }] }),
       vision: () => ({ text: JSON.stringify({ families: [{ name: "walk", frames: [1, 2, 3, 4, 5, 6] }] }) }) };`,
  );
  approve(path);
  const r = await cli([...args, "--provider-script", path, "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const d = JSON.parse(r.stdout);
  const made = d.imports as { facing: string; how: string; importDir: string }[];
  assert.deepEqual(
    made.map((i) => [i.facing, i.how]),
    [
      ["north", "generate"],
      ["south", "generate"],
      ["west", "mirror"],
    ],
  );
  const west = JSON.parse(
    await readFile(join(made[2]?.importDir as string, "grouping.json"), "utf8"),
  );
  assert.deepEqual(
    west.families.map((f: { facing: string; name: string }) => [f.facing, f.name]),
    [["west", "walk-west"]],
  );
});
