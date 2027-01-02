import "../fixtures/command-directory.ts";
import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { test } from "node:test";
import { pickCommand } from "../../src/commands/pick.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { loadSettings } from "../../src/settings.ts";
import type { ImageRequest, VisionRequest } from "../../src/gateway/provider.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { createRaster, encodePng, setPixel } from "../../src/image/raster.ts";
import { cli } from "../../src/testing/cli.ts";
import { readPuppet } from "../../src/puppet/store.ts";
import { checked, plan } from "../fixtures/painted-script.ts";
import { setup } from "../fixtures/painted-setup.ts";

test("new rounds plan freely until a human pick and reuse the latest matching pick after run removal", async (t) => {
  const { w, command, run } = await setup(undefined, "walk", true);
  const side = createRaster(64, 64);
  for (let x = 20; x < 35; x++)
    for (let y = 10; y < 45; y++) setPixel(side, x, y, [255, 0, 0, 255]);
  await writeFile(join(w.bibleDir, "refs/fern-sheet.png"), encodePng(side));
  let proposals = 0;
  let supplied = false;
  let interrupt = false;
  let painted: string[] = [];
  let names: string[] = [];
  t.mock.method(ScriptedProvider.prototype, "generateImage", async (request: ImageRequest) => {
    if (interrupt) throw new Error("interrupted");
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
  const args = (round: number, movement = walk) => [
    ...command.map((s) => (s === "walk" ? movement : s)),
    "--round",
    String(round),
  ];
  const build = (round: number, movement = walk) => run(...args(round, movement));
  const good = await build(1);
  await run("pick", "--candidate", "c1", "--run", good.runDir, "--target", join(w.dir, "headless"));
  const worse = await build(2);
  assert.equal(proposals, 2);
  assert.equal(good.split.reason, "no-pick");
  assert.equal(worse.split.reason, "no-pick");
  assert.equal(good.matches.at(-1).after, 1);
  assert.ok(worse.matches.at(-1).after < 1);
  const pick = async (run: string, target: string, delegated = false) => {
    const result = await runCommand(
      pickCommand,
      { run, candidate: "c1", target: join(w.dir, target) },
      {
        settings: {
          ...loadSettings(),
          mode: "attended",
          ...(delegated && { delegation: { by: "dev:example", scopes: ["pick"] } }),
        },
        log: () => {},
        prompt: { method: "tty", confirm: async () => true },
      },
    );
    assert.equal(result.exitCode, 0, result.error?.message);
    assert.equal(
      (result.fields?.["confirmation"] as { method: string }).method,
      delegated ? "delegated" : "tty",
    );
  };
  await run("puppet-edit", "--run", good.runDir, "--path", "parts.1.rest", "--value", "2");
  assert.deepEqual((await readPuppet(good.runDir)).matches, []);
  await pick(good.runDir, "first");
  interrupt = true;
  assert.notEqual((await cli(args(3))).code, 0);
  interrupt = false;
  const expected = (await readPuppet(worse.runDir)).provenance.answers[0];
  await pick(worse.runDir, "latest");
  const first = await build(3);
  assert.equal(first.split.source, basename(good.runDir));
  assert.deepEqual(
    first.rig.parts.map((p: { name: string }) => p.name),
    ["leg", "foot"],
  );
  await pick(good.runDir, "delegated", true);
  await rm(worse.runDir, { recursive: true });
  for (const round of [4, 5]) {
    const result = await build(round);
    assert.deepEqual(
      result.rig.parts.map((p: { name: string }) => p.name),
      ["upper", "lower", "foot"],
    );
    assert.equal(proposals, 2);
    assert.equal(result.split.source, basename(worse.runDir));
    assert.deepEqual((await readPuppet(result.runDir)).provenance.answers[0], expected);
  }
  const changed = await build(6, JSON.stringify({ walk: "Lift the foot high" }));
  assert.equal(changed.split.reason, "no-pick");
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
  await pick(mixed.runDir, "mixed");
  assert.equal((await run(...separate, "--round", "2")).split.source, basename(worse.runDir));
  setPixel(side, 25, 20, [0, 0, 255, 255]);
  await writeFile(join(w.bibleDir, "refs/fern-sheet.png"), encodePng(side));
  assert.equal((await build(7)).split.reason, "no-pick");
  assert.equal(proposals, 5);
});
