import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { requestChangeCommand } from "../../src/commands/request-change.ts";
import { runCommand } from "../../src/commands/runner.ts";
import {
  createRaster,
  decodeImage,
  encodePng,
  getPixel,
  setPixel,
} from "../../src/image/raster.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { writeSettings } from "../fixtures/env.ts";
import { SpendLedger } from "../../src/spend.ts";
import { libraryProfile } from "../fixtures/library.ts";
import { context, inProject, project, script } from "../fixtures/request-change.ts";

async function change(
  width: number,
  height: number,
  w: number,
  h: number,
  mask = true,
  outputChecked = false,
) {
  const strip = createRaster(width * 4, height);
  for (let x = 0; x < strip.width; x++)
    for (let y = 5; y < height - 4; y++)
      if (x % width >= 5 && x % width < width - 5) setPixel(strip, x, y, [60, 90, 140, 255]);
  const profile = libraryProfile();
  profile.frames = { width, height };
  const p = await project(
    { kind: "sprite-strip", assetId: "walker", animationFamily: "walk" },
    strip,
    { profile },
  );
  const reply = createRaster(w, h);
  for (let x = 4; x < w - 4; x++)
    for (let y = 4; y < h - 4; y++) setPixel(reply, x, y, [250, 10, 10, 255]);
  const s = await script(p.dir, {
    mask,
    outputChecked,
    reply: Buffer.from(encodePng(reply)).toString("base64"),
  });
  return inProject(p.dir, async () => {
    const args = {
      address: p.card,
      region: ["6,13,7,6 frame 2 : raise the paw"],
      candidates: 1,
      runs: p.runs,
      providerScript: s.path,
    };
    const ledger = SpendLedger.fromSettings(context().settings);
    const start = ledger.entries().length;
    const dry = await runCommand(requestChangeCommand, { ...args, dryRun: true }, context());
    assert.equal(dry.exitCode, 0, dry.error?.message);
    const jobs = dry.fields["jobs"] as { operation: string; count: number }[];
    const forecast = jobs.flatMap((j) => Array(j.count).fill(j.operation));
    const done = await runCommand(requestChangeCommand, args, context());
    const paid = ledger
      .entries()
      .slice(start)
      .map((e) => e.route.split(":")[1]);
    const output = async () => {
      assert.equal(done.exitCode, 0, done.error?.message);
      const after = decodeImage(await readFile(join(done.fields["runDir"] as string, "c1.png")));
      assert.deepEqual([after.width, after.height], [strip.width, strip.height]);
      let inside = 0,
        outside = 0;
      for (let x = 0; x < strip.width; x++)
        for (let y = 0; y < height; y++) {
          const pixel = getPixel(after, x, y);
          if (getPixel(strip, x, y).every((v, i) => v === pixel[i])) continue;
          if (x >= width + 6 && x < width + 13 && y >= 13 && y < 19) inside++;
          else outside++;
        }
      return { inside, outside };
    };
    return { forecast, paid, done, output, calls: await s.calls() };
  });
}

for (const [width, height, w, h] of [
  [30, 32, 64, 64],
  [40, 48, 64, 80],
  [32, 32, 64, 64],
] as const)
  test(`masked ${width}x${height} keeps outside RGBA and pays only for the forecast`, async () => {
    const { output, forecast, paid, calls } = await change(width, height, w, h);
    assert.deepEqual(forecast, ["prompt-policy", "edit"]);
    assert.deepEqual(paid, forecast);
    assert.equal(calls.length, 1);
    assert.ok(calls[0]?.mask);
    assert.deepEqual(await output(), { inside: 42, outside: 0 });
  });

for (const checked of [false, true])
  test(`${checked ? "provider-rejected" : "incompatible"} masked frame fails with both sizes`, async () => {
    const { done, paid } = await change(30, 32, 96, 48, true, checked);
    assert.equal(done.error?.code, "provider_error");
    assert.deepEqual(done.fields["candidates"], []);
    for (const size of ["30x32", "96x48"]) assert.ok(done.error.message.includes(size));
    assert.deepEqual(paid, ["prompt-policy", "edit"]);
  });

test("unmasked frame forecasts scale and replaces the frame", async () => {
  const { forecast, output, calls } = await change(30, 32, 64, 64, false);
  assert.deepEqual(forecast, ["prompt-policy", "edit", "fix-scale"]);
  assert.equal(calls[0]?.mask, null);
  assert.ok((await output()).outside > 0);
});

test("a masked frame accepts the exact size requested by an images API route", async () => {
  writeSettings({
    routes: {
      edit: {
        provider: "scripted",
        model: "scripted/image",
        size: "96x48",
        outputGrant: defaultRoutes.edit.outputGrant!,
        estimatedCostUsd: 0.1,
      },
    },
  });
  const { output, paid } = await change(30, 32, 96, 48);
  assert.deepEqual(await output(), { inside: 42, outside: 0 });
  assert.deepEqual(paid, ["prompt-policy", "edit"]);
});
