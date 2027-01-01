import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cli } from "../../src/testing/cli.ts";
import { approve } from "./env.ts";
import { drawing } from "./puppet-script.ts";
import { syntheticBibleMd, syntheticWorld } from "./synthetic.ts";

export async function puppetFixture(animal: boolean, edit = "", held = false) {
  const w = await syntheticWorld();
  await writeFile(join(w.bibleDir, "refs/fern-sheet.png"), drawing(animal, "approved", edit));
  const bible = await syntheticBibleMd(w, (b) => {
    b.identities.fern = {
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
  const profile = join(w.dir, "profile.json");
  await writeFile(
    profile,
    JSON.stringify(held ? { ...w.profile, style: { color: { rule: "palette" } } } : w.profile),
  );
  const providerScript = fileURLToPath(
    new URL(animal ? "./animal-script.ts" : "./puppet-script.ts", import.meta.url),
  );
  approve(providerScript);
  const args = { subject: "fern", profile, bible, ...(held && { held: "cup" }), runs: w.runsDir };
  async function run(...argv: string[]) {
    const r = await cli([...argv, "--json"]);
    assert.equal(r.code, 0, r.stderr + r.stdout.slice(0, 500));
    return JSON.parse(r.stdout);
  }
  const command = [
    "puppet",
    ...(animal ? ["--quadruped"] : []),
    "--provider-script",
    providerScript,
    ...Object.entries(args).flatMap(([key, v]) => ["--" + key, v]),
  ];
  return { w, args, run, command, providerScript };
}
