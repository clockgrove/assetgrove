import "../fixtures/command-directory.ts";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { plan } from "../fixtures/painted-script.ts";
import type { Rig } from "../../src/puppet/runtime.ts";
import { cli } from "../../src/testing/cli.ts";
import { approve } from "../fixtures/env.ts";
import { syntheticBibleMd, syntheticWorld } from "../fixtures/synthetic.ts";

test("a review tucks a limb end behind a smaller paw only while preserving the fitted outline", async (t) => {
  const w = await syntheticWorld();
  const side = createRaster(64, 96);
  const sheet = createRaster(128, 96);
  function block(image: typeof side, left: number, top: number, width: number, height: number) {
    for (let y = top; y < top + height; y++)
      for (let x = left; x < left + width; x++) setPixel(image, x, y, [200, 100, 50, 255]);
  }
  block(sheet, 12, 8, 20, 64);
  block(sheet, 76, 8, 16, 16);
  block(side, 22, 8, 20, 64);
  block(side, 24, 68, 16, 16);
  const path = "refs/fern-sheet.png";
  await writeFile(join(w.bibleDir, path), encodePng(side));
  const bible = await syntheticBibleMd(w, (b) => {
    b.identities.fern = {
      approved: true,
      version: "1",
      turnaround: path,
      signatureFeatures: ["leg", "paw"],
      proportions: "upright",
      palette: ["#c86432"],
    };
    b.anchors.positive.find((a) => a.path === path)!.view = "left";
  });
  const profile = join(w.dir, "profile.json");
  await writeFile(profile, JSON.stringify(w.profile));
  const script = fileURLToPath(new URL("../fixtures/painted-script.ts", import.meta.url));
  approve(script);
  const paint = t.mock.method(ScriptedProvider.prototype, "generateImage", async () => ({
    requestId: "paint",
    images: [{ mediaType: "image/png", bytes: encodePng(sheet) }],
  }));
  let lose = false;
  let fitted!: Rig;
  const fault = "Shin end sticks out beside the smaller paw";
  const fix = { pin: [0.5, 0.25], attach: [0.5, 0.99], size: 1.05, rest: 0 };
  const read = ScriptedProvider.prototype.analyzeImages;
  const calls = t.mock.method(
    ScriptedProvider.prototype,
    "analyzeImages",
    async function (this: ScriptedProvider, request: Parameters<typeof read>[0]) {
      const result = await read.call(this, request);
      const data = JSON.parse(result.text);
      if (data.writing)
        Object.assign(
          data,
          plan([
            { name: "leg", pictures: { shin: "leg" } },
            { name: "paw", pictures: { foot: "paw" } },
          ]),
        );
      if (data.labels) {
        data.labels = [
          { name: "shin", value: [1] },
          { name: "foot", value: [2] },
        ];
        data.warnings = ["check wrist"];
      } else if (data.cycles) {
        data.height = 44;
        const base = { ...data.parts[0], far: false };
        data.parts = [
          { ...base, name: "leg", rest: 8 },
          { ...base, name: "paw", parent: "leg", attach: [0.85, 0.9], pin: [0.1, 0.25], rest: 8 },
        ];
        for (const cycle of data.cycles) cycle.value.moments[0].angles = [];
      } else if (data.change) {
        const input = JSON.parse(request.prompt.split("<data>")[1]!.split("</data>")[0]!);
        assert.deepEqual(input.holdGeometry, ["leg", "paw"]);
        if (input.round === 2)
          assert.ok(input.concerns.some((note: string) => note.includes(fault)));
        fitted = input.rig;
        for (const part of input.rig.parts) delete part.wide;
        data.faults = [];
        data.change = {
          ...(lose && { height: 22 }),
          cycles: { wave: { moments: { 0: { angles: { paw: 66 } } } } },
          parts: {
            leg: { rest: 60 },
            paw: {
              jointFault: fault,
              ...fix,
              size: lose ? 4 : fix.size,
            },
          },
        };
      }
      return { ...result, text: JSON.stringify(data) };
    },
  );
  const command = ["puppet", "--subject", "fern", "--profile", profile, "--bible", bible];
  const options = ["--cycles", "walk,wave", "--provider-script", script, "--json"];
  for (lose of [false, true]) {
    const runs = join(w.runsDir, String(lose));
    const answer = await cli([...command, ...options, "--runs", runs]);
    assert.equal(answer.code, 0, answer.stderr + answer.stdout.slice(0, 500));
    const { matches, rig, warnings } = JSON.parse(answer.stdout);
    assert.equal(calls.mock.callCount(), lose ? 11 : 5);
    assert.equal(paint.mock.callCount(), lose ? 2 : 1);
    assert.equal(matches.length, lose ? 3 : 2);
    assert.deepEqual(rig.parts[0], { ...fitted.parts[0], rest: lose ? 4 : 0 });
    if (lose) {
      assert.deepEqual(rig.parts[1], fitted.parts[1]);
      assert.equal(matches[1].before, matches[0].after);
      assert.ok(matches[1].after > matches[1].before);
      assert.equal(matches[2].overlap, matches[1].overlap);
      assert.equal(rig.height, fitted.height);
      assert.deepEqual(rig.cycles, fitted.cycles);
      assert.equal(rig.cycles.wave.moments[0].angles.paw, 29);
      assert.equal(warnings.length, 5);
      assert.ok(warnings.at(-1).includes(fault));
    } else {
      assert.deepEqual(rig.parts[1], { ...fitted.parts[1], ...fix });
      assert.ok(rig.height > fitted.height);
      assert.equal(rig.cycles.walk.moments[0].angles.paw, 0);
      assert.equal(rig.cycles.wave.moments[0].angles.paw, 66);
      assert.ok(matches[1].overlap > matches[0].overlap);
      assert.equal(warnings.length, 2);
    }
  }
});
