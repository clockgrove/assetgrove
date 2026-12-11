/** The commands that send an image refuse exactly the local ones they would send (#939). */
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BIBLE_PRESETS, serializeBible } from "../../src/bible.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/cli.ts";
import { syntheticSheet } from "../fixtures/sheet.ts";
import { syntheticProfile } from "../fixtures/synthetic.ts";

const SCRIPT = fileURLToPath(new URL("../fixtures/identity-script.ts", import.meta.url));
approve(SCRIPT);

const sha = async (path: string) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

async function importFlags(root: string, sheet: string): Promise<string[]> {
  await writeFile(join(root, "sheet.png"), syntheticSheet().png);
  await writeFile(join(root, "profile.json"), JSON.stringify(syntheticProfile()));
  return [
    ...["import", "--sheet", sheet, "--profile", join(root, "profile.json")],
    ...["--asset", "fern", "--tool", "hand drawn", "--imports", join(root, "imports")],
    ...["--provider-script", SCRIPT, "--json"],
  ];
}

async function lockBible(root: string, local: string): Promise<string> {
  const ref = createRaster(24, 24);
  setPixel(ref, 3, 3, [180, 90, 40, 255]);
  await mkdir(join(root, "art"), { recursive: true });
  const data = structuredClone(BIBLE_PRESETS["cozy-storybook"]!);
  data.referenceLicense = "NOASSERTION";
  data.world = "Synthetic";
  data.identities = {};
  for (const name of ["fern", "bram"]) {
    await writeFile(join(root, `art/${name}-turnaround.png`), encodePng(ref));
    data.identities[name] = {
      version: `${name}-3`,
      approved: true,
      ...(name === local && { use: "local" as const }),
      turnaround: `${name}-turnaround.png`,
      signatureFeatures: ["striped tail"],
      proportions: "round body",
      palette: ["#b45a28"],
    };
  }
  const bible = join(root, "art/BIBLE.md");
  await writeFile(bible, serializeBible(data, "# Synthetic\n\n## Do's and Don'ts\nDo.\n"));
  return bible;
}

test("import refuses a --sheet marked local when a call would send it, before any run is opened", async () => {
  const root = await mkdtemp(join(tmpdir(), "local-sources-"));
  const flags = await importFlags(root, `${join(root, "sheet.png")}#use=local`);
  const out = await cli([...flags, "--dry-run"]);
  assert.equal(out.code, 2, out.stdout + out.stderr);
  const doc = JSON.parse(out.stdout);
  assert.equal(doc.error.code, "invalid_input");
  const [image] = doc.error.localImages;
  assert.equal(image.path, join(root, "sheet.png"));
  assert.equal(image.sha256, await sha(join(root, "sheet.png")));
  assert.deepEqual(image.from, { suffix: "#use=local", option: "--sheet" });
  assert.equal(image.command, "import");
  assert.match(image.route, /:vision:/);
});

test("identity-check refuses a lock marked local, naming the lock", async () => {
  const bible = await lockBible(await mkdtemp(join(tmpdir(), "local-sources-")), "bram");
  const flags = ["identity-check", "--bible", bible, "--provider-script", SCRIPT, "--json"];
  const out = await cli([...flags, "--dry-run"]);
  assert.equal(out.code, 2, out.stdout + out.stderr);
  const [image] = JSON.parse(out.stdout).error.localImages;
  assert.equal(image.path, "bram-turnaround.png");
  assert.deepEqual(image.from, { bible, entry: "identities.bram" });
  assert.equal(image.command, "identity-check");
  assert.match(image.route, /identity-check/);
});

test("import sends only its own subject's lock, so another subject's local lock is not refused", async () => {
  const root = await mkdtemp(join(tmpdir(), "local-sources-"));
  const bible = await lockBible(root, "bram");
  const flags = await importFlags(root, join(root, "sheet.png"));
  const out = await cli([...flags, "--lock-bible", bible, "--dry-run"]);
  assert.equal(out.code, 0, out.stdout + out.stderr);
});
