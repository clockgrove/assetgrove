import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cli } from "../../src/testing/cli.ts";
import { approve, stateDir } from "./env.ts";
import { drawing } from "./painted-script.ts";
import { syntheticBibleMd, syntheticWorld } from "./synthetic.ts";

export async function setup(
  providerScript = fileURLToPath(new URL("./painted-script.ts", import.meta.url)),
  cycles = "walk,wave",
  singleView = false,
) {
  // Each world starts with identical art and movements but its own pick history.
  await rm(join(stateDir, "puppet-splits"), { recursive: true, force: true });
  const w = await syntheticWorld();
  await writeFile(join(w.bibleDir, "refs/fern-sheet.png"), drawing());
  const bible = await syntheticBibleMd(w, (b) => {
    b.identities.fern = {
      approved: true,
      version: "1",
      turnaround: singleView ? "refs/fern-sheet.png" : "refs/fern-turnaround.png",
      ...(!singleView && { references: ["refs/fern-sheet.png"] }),
      signatureFeatures: ["scarf"],
      proportions: "two heads tall",
      palette: ["#c86432"],
    };
    b.anchors.positive.find((a) => a.path === "refs/fern-sheet.png")!.view = "left";
  });
  const profile = join(w.dir, "profile.json");
  await writeFile(profile, JSON.stringify({ ...w.profile, style: { color: { rule: "palette" } } }));
  approve(providerScript);
  const args = { subject: "fern", profile, bible, cycles, runs: w.runsDir };
  async function run(...argv: string[]) {
    const r = await cli([...argv, "--json"]);
    assert.equal(r.code, 0, r.stderr + r.stdout.slice(0, 500));
    return JSON.parse(r.stdout);
  }
  const command = [
    "puppet",
    "--provider-script",
    providerScript,
    ...Object.entries(args).flatMap(([key, v]) => ["--" + key, v]),
  ];
  return { w, args, run, command, providerScript };
}
