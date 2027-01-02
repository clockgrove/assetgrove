import "../fixtures/command-directory.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, decodePng, encodePng, setPixel } from "../../src/image/raster.ts";
import { review } from "../../src/puppet/review.ts";
import { cli } from "../../src/testing/cli.ts";
import { approve } from "../fixtures/env.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("a close standing match saves one correction unless a concern remains", async (t) => {
  const w = await syntheticWorld();
  const side = createRaster(64, 96);
  const sheet = createRaster(128, 96);
  for (let y = 8; y < 88; y++)
    for (let x = 12; x < 52; x++) {
      setPixel(side, x, y, [200, 100, 50, 255]);
      for (const offset of [0, 64]) setPixel(sheet, x + offset, y, [200, 100, 50, 255]);
    }
  const path = "refs/fern-sheet.png";
  await writeFile(join(w.bibleDir, path), encodePng(side));
  const bible = await syntheticBibleMd(w, (b) => {
    b.identities.fern = {
      approved: true,
      version: "1",
      turnaround: path,
      signatureFeatures: ["bud"],
      proportions: "upright",
      palette: ["#c86432"],
    };
    b.anchors.positive.find((a) => a.path === path)!.view = "left";
  });
  const profile = join(w.dir, "profile.json");
  await writeFile(profile, JSON.stringify(w.profile));
  const script = fileURLToPath(new URL("../fixtures/painted-script.ts", import.meta.url));
  approve(script);
  t.mock.method(ScriptedProvider.prototype, "generateImage", async () => ({
    requestId: "paint",
    images: [{ mediaType: "image/png", bytes: encodePng(sheet) }],
  }));
  let concern = false;
  let corrections = 0;
  const read = ScriptedProvider.prototype.analyzeImages;
  t.mock.method(
    ScriptedProvider.prototype,
    "analyzeImages",
    async function (this: ScriptedProvider, request: Parameters<typeof read>[0]) {
      const result = await read.call(this, request);
      const data = JSON.parse(result.text);
      if (data.labels) {
        data.labels[0].value = [1];
        data.warnings = concern ? ["check layering"] : [];
      } else if (data.cycles) {
        data.height = 40;
        data.parts[0].far = false;
        data.parts[0].rest = 8;
      } else if (data.change) {
        corrections++;
        const input = JSON.parse(request.prompt.split("<data>")[1]!.split("</data>")[0]!);
        assert.equal(input.rig.parts[0].rest, 0);
        assert.deepEqual(input.holdGeometry, ["bud"]);
        data.faults = [];
        data.change = { parts: { bud: { rest: -8 } } };
      }
      return { ...result, text: JSON.stringify(data) };
    },
  );
  const command = ["puppet", "--subject", "fern", "--profile", profile, "--bible", bible];
  const options = ["--cycles", "walk,wave", "--provider-script", script, "--json"];
  for (concern of [false, true]) {
    const runs = join(w.runsDir, String(concern));
    const answer = await cli([...command, ...options, "--runs", runs]);
    assert.equal(answer.code, 0, answer.stderr + answer.stdout.slice(0, 500));
    const { matches, review: file, runDir, rig } = JSON.parse(answer.stdout);
    assert.equal(corrections, Number(concern));
    assert.equal(matches.length, 1 + corrections);
    assert.ok(matches[0].before < matches[0].after);
    assert.equal(matches[0].after, 1);
    assert.equal(matches[0].overlap, 1);
    if (concern) {
      assert.equal(matches[1].before, 1);
      assert.equal(matches[1].after, 1);
      assert.equal(rig.parts[0].rest, 0);
    }
    const part = decodePng(await readFile(join(runDir, "parts", "shut.png")));
    const plain = review(rig, { shut: part, wide: part }, side, concern ? ["check layering"] : []);
    assert.ok(decodePng(await readFile(file)).height > decodePng(plain).height);
  }
});
