// Run with --paid to paint the player using your configured routes and spend ledger.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { drawText } from "../src/image/digits.ts";
import { createRaster, encodeReferencePng, setPixel } from "../src/image/raster.ts";
import { cli } from "../src/testing/cli.ts";
import { syntheticBibleMd, syntheticWorld } from "../test/fixtures/synthetic.ts";

const player = createRaster(420, 640);
const navy = [24, 39, 72, 255];
const skin = [203, 131, 82, 255];
const blue = [14, 123, 187, 255];
const white = [255, 255, 255, 255];
function block(x: number, y: number, w: number, h: number, colour: number[]) {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) setPixel(player, i, j, colour);
}
// Left profile with a cap visor, nose and boots pointing left.
for (const x of [144, 240]) {
  block(x, 388, 56, 168, skin);
  block(x, 500, 56, 78, white);
  block(x - 42, 572, 98, 36, navy);
}
block(132, 338, 176, 90, navy);
block(183, 122, 64, 88, skin);
block(130, 60, 136, 110, skin);
block(104, 110, 32, 22, skin);
block(148, 90, 13, 16, navy);
block(130, 32, 136, 48, blue);
block(64, 66, 202, 16, navy);
block(126, 188, 182, 172, blue);
block(272, 232, 50, 144, skin);
block(263, 188, 70, 84, navy);
drawText(player, "27", 144, 222, 15, white);

const world = await syntheticWorld();
const path = "refs/fern-sheet.png";
const original = join(world.bibleDir, path);
await writeFile(original, encodeReferencePng(player));
const bible = await syntheticBibleMd(world, (b) => {
  b.identities.fern = {
    approved: true,
    version: "1",
    turnaround: "refs/fern-turnaround.png",
    references: [path],
    signatureFeatures: ["blue jersey"],
    proportions: "four heads tall",
    palette: ["#0e7bbb"],
  };
  b.anchors.positive.find((a) => a.path === path)!.view = "left";
});
const profile = join(world.dir, "profile.json");
await writeFile(profile, JSON.stringify(world.profile));
console.log(original);
const result = await cli([
  "puppet",
  "--subject",
  "fern",
  "--bible",
  bible,
  "--profile",
  profile,
  "--mark",
  "large white digits 27 on the blue jersey chest, reading 2 then 7 from left to right",
  "--runs",
  world.runsDir,
  "--cap",
  "3",
  "--json",
  ...(process.argv.includes("--paid") ? [] : ["--dry-run"]),
]);
if (result.code) {
  console.error(result.stderr, result.stdout);
  process.exitCode = result.code;
} else {
  const { runDir, spentUsd, warnings, plan } = JSON.parse(result.stdout);
  console.log({ runDir, spentUsd, warnings, plan });
}
