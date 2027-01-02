import "../fixtures/command-directory.ts";
import assert from "node:assert/strict";
import { rename, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { test } from "node:test";
import type { ImageRequest, VisionRequest } from "../../src/gateway/provider.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { readPuppet } from "../../src/puppet/store.ts";
import { checked, plan } from "../fixtures/painted-script.ts";
import { setup } from "../fixtures/painted-setup.ts";

test("new rounds use the better measured limb split for the same art and movements", async (t) => {
  const { w, command, run } = await setup(undefined, "walk", true);
  const side = createRaster(64, 64);
  for (let x = 20; x < 35; x++)
    for (let y = 10; y < 45; y++) setPixel(side, x, y, [255, 0, 0, 255]);
  await writeFile(join(w.bibleDir, "refs/fern-sheet.png"), encodePng(side));
  let proposals = 0;
  let supplied = false;
  let painted: string[] = [];
  let names: string[] = [];
  t.mock.method(ScriptedProvider.prototype, "generateImage", async (request: ImageRequest) => {
    const count = request.prompt.includes("upper") && !supplied ? 3 : 2;
    const sheet = createRaster(120, 64);
    for (let i = 0; i < count; i++)
      for (let x = 5; x < 20; x++)
        for (let y = 5; y < 30; y++)
          setPixel(sheet, 35 * i + x, y, count === 2 ? [255, 0, 0, 255] : [0, 0, 255, 255]);
    return { requestId: "sheet", images: [{ mediaType: "image/png", bytes: encodePng(sheet) }] };
  });
  t.mock.method(ScriptedProvider.prototype, "analyzeImages", async (request: VisionRequest) => {
    const keys = request.responseSchema?.["required"] as string[];
    const reply = (answer: unknown) => ({ requestId: keys[0], text: JSON.stringify(answer) });
    if (keys.includes("writing")) {
      names = ++proposals === 1 ? ["leg", "foot"] : ["upper", "lower", "foot"];
      return reply(plan(names.map((name) => ({ name, pictures: { [name]: name } }))));
    }
    if (keys.includes("labels")) {
      const data = JSON.parse(request.prompt.split("<data>")[1]!.split("</data>")[0]!);
      painted = data.map((p: { id: string }) => p.id);
      names = supplied ? [...painted, "foot"] : painted;
      return reply({
        labels: painted.map((name, i) => ({ name, value: [i + 1] })),
        faults: [],
        warnings: [],
      });
    }
    if (keys.includes("readings")) return { requestId: "check", ...checked(painted.length) };
    if (keys.includes("change")) return reply({ faults: [], change: {} });
    const moments = [{ angles: [], contact: null, height: 20, rise: null }];
    return reply({
      height: 20,
      warnings: [],
      parts: names.map((name, i) => ({
        name,
        parent: names[i - 1] ?? null,
        pin: [0.5, 0.5],
        attach: [0.5, 0.9],
        rest: 0,
        size: null,
        offsets: null,
        far: false,
        soft: false,
        bends: false,
      })),
      cycles: [{ name: "walk", value: { travels: false, moments } }],
    });
  });
  const walk = JSON.stringify({ walk: "Trudge through a blizzard" });
  const build = (round: number, movement = walk) =>
    run(...command.map((s) => (s === "walk" ? movement : s)), "--round", String(round));
  // Independent builds can finish before either sees the other.
  const good = await build(1);
  assert.equal(good.split.reason, "no-compatible-plan");
  await run("puppet-edit", "--run", good.runDir, "--path", "parts.1.rest", "--value", "2");
  assert.deepEqual((await readPuppet(good.runDir)).matches, []);
  const saved = join(w.dir, "saved");
  await rename(good.runDir, saved);
  const worse = await build(2);
  await rename(saved, join(w.runsDir, basename(good.runDir)));
  assert.equal(good.matches.at(-1).after, 1);
  assert.ok(worse.matches.at(-1).after < 1);
  for (const round of [3, 4]) {
    const result = await build(round);
    assert.deepEqual(
      result.rig.parts.map((p: { name: string }) => p.name),
      ["leg", "foot"],
    );
    assert.equal(proposals, 2);
    assert.equal(result.split.score, 1);
    if (round === 3) assert.equal(result.split.source, basename(good.runDir));
    const { provenance } = await readPuppet(result.runDir);
    assert.deepEqual(provenance.answers[0], (await readPuppet(good.runDir)).provenance.answers[0]);
  }
  const changed = await build(5, JSON.stringify({ walk: "Lift the foot high" }));
  assert.equal(changed.split.reason, "no-compatible-plan");
  assert.equal(proposals, 3);
  const file = join(w.dir, "parts.json");
  await writeFile(
    file,
    JSON.stringify(
      ["upper", "lower", "foot"].map((name) => ({ name, pictures: { [name]: name } })),
    ),
  );
  // Only the supplied list is staged here. Its foot carries the good run’s provenance.
  const separate = command.map((arg) =>
    arg === w.runsDir ? join(w.dir, "separate") : arg === "walk" ? walk : arg,
  );
  supplied = true;
  const mixed = await run(...separate, "--parts", file, "--pictures", join(good.runDir, "parts"));
  supplied = false;
  assert.ok(mixed.matches.length);
  assert.equal((await run(...separate, "--round", "2")).split.reason, "no-compatible-plan");
  setPixel(side, 25, 20, [0, 0, 255, 255]);
  await writeFile(join(w.bibleDir, "refs/fern-sheet.png"), encodePng(side));
  assert.equal((await build(6)).split.reason, "no-compatible-plan");
  assert.equal(proposals, 6);
});
