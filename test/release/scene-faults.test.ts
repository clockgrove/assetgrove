import "../fixtures/command-directory.ts";
import { approve } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { drawText } from "../../src/image/digits.ts";
import { fill } from "../../src/contact.ts";
import { createRaster, encodePng, decodePng, getPixel } from "../../src/image/raster.ts";
import {
  appendAnnotation,
  appendVersion,
  emptyReview,
  writeReview,
} from "../../src/library/review.ts";
import { pickedRecord } from "../../src/library/picked.ts";
import { cli } from "../../src/testing/cli.ts";
import { fixtureLibrary, sha256, GAME } from "../fixtures/library.ts";
import { gitTarget } from "../fixtures/git.ts";
import { useSigning } from "../fixtures/signing.ts";
import { runCommand } from "../../src/commands/runner.ts";
import { confirmCommand } from "../../src/commands/confirm.ts";
import { loadSettings } from "../../src/settings.ts";

function version(bytes: Uint8Array) {
  const hash = sha256(bytes);
  return appendVersion(emptyReview(`asset://${GAME}/big/review`), {
    sha256: hash,
    at: "2026-01-01T00:00:00Z",
    run: "r-0123456789abcdef",
    candidate: "c1",
    confirmation: { method: "headless", operator: "test" },
  });
}
function approved(review: ReturnType<typeof version>, hash: string) {
  return writeReview(
    appendAnnotation(review, {
      type: "Annotation",
      motivation: "assessing",
      "ag:action": "approve",
      created: "2026-01-02T00:00:00Z",
      target: { source: "big.png", "ag:version": hash },
    }),
  );
}
async function scene(t: TestContext) {
  const { dir, root, runsDir } = fixtureLibrary();
  gitTarget(dir);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(root, "big.png"),
    script = join(dir, "faults.mjs"),
    things = join(dir, "things.json");
  const list = {
    view: "side",
    light: "one",
    things: [{ name: "post", x: 10, y: 10, width: 20, height: 42, grounded: true }],
  };
  await writeFile(things, JSON.stringify(list));
  const plate = createRaster(128, 96);
  plate.data.fill(255);
  const frame = structuredClone(plate),
    cut = structuredClone(plate),
    mask = structuredClone(plate);
  fill(cut, 0, 0, 128, 96, [255, 0, 255, 255]);
  fill(mask, 0, 0, 128, 96, [120, 120, 120, 255]);
  for (const image of [cut, frame]) fill(image, 12, 12, 16, 36, [10, 20, 30, 255]);
  const bytes = encodePng(frame);
  await writeFile(source, bytes);
  await writeFile(join(root, "big.review.json"), approved(version(bytes), sha256(bytes)));
  await writeFile(join(dir, "plate"), encodePng(plate));
  await writeFile(join(dir, "cut"), encodePng(cut));
  await writeFile(join(dir, "mask"), encodePng(mask));
  await writeFile(
    script,
    `import {readFileSync,appendFileSync} from "node:fs";
 export default {vision:()=>({text:""}),image:({prompt},i)=>{appendFileSync(new URL("edits",import.meta.url),String(i));return {images:[{mediaType:"image/png",bytes:readFileSync(new URL(prompt.includes("mirror mask")?"mask":["plate","cut","front"][i],import.meta.url))}]}}}`,
  );
  approve(script);
  await useSigning({
    routes: {
      edit: {
        model: "test-scene",
        provider: "scripted",
        size: "128x96",
        estimatedCostUsd: 0.1,
        outputGrant: { license: "MIT", plan: "test", commercial: true, relabel: true },
      },
    },
  });
  const run = (...flags: string[]) =>
    cli([
      "layer-scene",
      "--source",
      source,
      "--profile",
      join(dir, ".assetgrove", "profile.json"),
      "--target",
      dir,
      "--provider-script",
      script,
      "--runs",
      runsDir,
      "--things",
      things,
      ...flags,
    ]);
  return { dir, root, things, list, cut, plate, run };
}

test("invalid lists, hidden and empty lifts refuse the scene", async (t) => {
  const { dir, things, list, cut, run } = await scene(t);
  await writeFile(things, JSON.stringify({ ...list, things: [] }));
  assert.equal(JSON.parse((await run("--json")).stdout).error.code, "invalid_input");
  const front = structuredClone(cut);
  fill(front, 2, 2, 40, 60, [10, 20, 30, 255]);
  await writeFile(join(dir, "front"), encodePng(front));
  const cover = { name: "front", x: 2, y: 2, width: 40, height: 60, grounded: true };
  await writeFile(things, JSON.stringify({ ...list, things: [...list.things, cover] }));
  const hidden = JSON.parse((await run("--json")).stdout);
  assert.equal(hidden.error.code, "qa_found_nothing");
  assert.ok(!hidden.batch);
  await writeFile(things, JSON.stringify(list));
  fill(cut, 0, 0, 128, 96, [255, 0, 255, 255]);
  await writeFile(join(dir, "cut"), encodePng(cut));
  const result = JSON.parse((await run("--json")).stdout);
  assert.equal(result.error.code, "qa_found_nothing");
  assert.ok(!result.batch);
});

test("another round repeats all scene edits", async (t) => {
  const { dir, run } = await scene(t);
  await run("--json");
  await run("--round", "2", "--json");
  assert.equal(await readFile(join(dir, "edits"), "utf8"), "012012");
});

test("scene faults stage for review and require a human batch pick", async (t) => {
  const { dir, root, plate, run } = await scene(t);
  fill(plate, 70, 40, 30, 30, [30, 40, 50, 255]);
  await writeFile(join(dir, "plate"), encodePng(plate));
  const out = await run("--json");
  assert.equal(out.code, 0, out.stdout);
  const staged = JSON.parse(out.stdout);
  const names: string[] = staged.faults.map((f: { name: string }) => f.name);
  assert.deepEqual(names, ["background", "rebuilt", "mirror"]);
  const sheet = decodePng(await readFile(staged.review));
  assert.equal(sheet.height, 2 * 472 + 24 * names.length);
  for (const [i, name] of names.entries()) {
    const width = 8 * name.length;
    const label = createRaster(width, 10);
    label.data.fill(255);
    drawText(label, name, 0, 0, 2, [160, 30, 20, 255]);
    const top = 2 * 472 + 24 * i + 6;
    for (let y = 0; y < 10; y++)
      for (let x = 0; x < width; x++)
        assert.deepEqual(getPixel(sheet, x + 8, y + top), getPixel(label, x, y));
  }
  const text = await run("--round", "2");
  assert.equal(text.code, 0, text.stdout);
  for (const name of names) assert.ok(text.stdout.includes("--accept-fault " + name));
  const pick = ["pick", "--batch", staged.batch, "--json"];
  const refused = JSON.parse((await cli(pick)).stdout);
  assert.equal(refused.error.code, "invalid_input");
  for (const name of names) assert.ok(refused.error.message.includes(name));
  assert.equal(
    (await cli(["pick", "--run", staged.runDir, "--candidate", "c1", "--target", dir])).code,
    2,
  );
  assert.equal((await cli([...pick, "--accept-fault", "mirror"])).code, 2);
  const accept = [...pick, ...names.flatMap((name: string) => ["--accept-fault", name])];
  assert.equal((await cli([...accept, "--accept-fault", "unknown"])).code, 2);
  const pending = JSON.parse((await cli(accept)).stdout).error;
  assert.equal(pending.code, "confirmation_required");
  assert.ok(!existsSync(join(root, staged.manifest)));
  const person = await runCommand(
    confirmCommand,
    { id: pending.confirmation.id },
    {
      settings: loadSettings(),
      log: () => {},
      prompt: { method: "tty", confirm: async () => true },
    },
  );
  assert.equal(person.exitCode, 0, person.error?.message);
  const result = await cli(accept);
  assert.equal(result.code, 0, result.stdout);
  const picked = JSON.parse(await readFile(join(root, staged.manifest), "utf8"));
  assert.deepEqual(picked, staged.scene);
  assert.ok(existsSync(join(root, picked.pieces[0].file)));
  assert.deepEqual(
    pickedRecord(join(root, picked.background)).record?.acceptedFaults,
    staged.faults,
  );
});
